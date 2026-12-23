import { CircuitBreakerService } from './circuit-breaker.service';

describe('CircuitBreakerService', () => {
  const MINUTE = 60_000;
  const fail = () => Promise.reject(new Error('AI down'));
  let breaker: CircuitBreakerService;

  beforeEach(() => {
    jest.useFakeTimers();
    // Just enough of Redis: values that disappear when their time is up
    const store = new Map<string, { value: string; until: number }>();
    const read = (key: string) => {
      const item = store.get(key);
      return item && item.until > Date.now() ? item : undefined;
    };
    breaker = new CircuitBreakerService({
      get: (key: string) => Promise.resolve(read(key)?.value ?? null),
      set: (key: string, value: string, _px: 'PX', ms: number) =>
        Promise.resolve(store.set(key, { value, until: Date.now() + ms })),
      del: (key: string) => Promise.resolve(store.delete(key)),
      incr: (key: string) => {
        const item = read(key) ?? { value: '0', until: Infinity };
        store.set(key, { ...item, value: String(Number(item.value) + 1) });
        return Promise.resolve(Number(item.value) + 1);
      },
      pexpire: (key: string, ms: number) =>
        Promise.resolve((store.get(key)!.until = Date.now() + ms)),
    } as any);
  });

  afterEach(() => jest.useRealTimers());

  const failTimes = async (times: number) => {
    for (let i = 0; i < times; i++) {
      await expect(breaker.execute('ai', fail)).rejects.toThrow('AI down');
    }
  };

  it('stops calling the service after 5 failures and recovers by itself', async () => {
    await failTimes(5);
    const action = jest.fn().mockResolvedValue('ok');
    await expect(breaker.execute('ai', action)).rejects.toThrow('OPEN');
    expect(action).not.toHaveBeenCalled();

    jest.advanceTimersByTime(5 * MINUTE);
    await expect(breaker.execute('ai', action)).resolves.toBe('ok');
    await failTimes(4); // the success cleared the count
    await expect(breaker.execute('ai', action)).resolves.toBe('ok');
  });

  it('opens again on the first failure after the cooldown', async () => {
    await failTimes(5);
    jest.advanceTimersByTime(5 * MINUTE);
    await failTimes(1);
    await expect(breaker.execute('ai', fail)).rejects.toThrow('OPEN');
  });
});
