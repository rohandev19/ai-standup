import { REDIS_CONNECTION, WORKER_OPTIONS } from './queue-options';

describe('queue connections while Redis is away', () => {
  it('lets workers wait, because failing at once freezes the API', () => {
    expect(WORKER_OPTIONS.connection).toMatchObject({
      enableOfflineQueue: true,
      maxRetriesPerRequest: null,
    });
  });

  it('lets a request that adds a job fail at once', () => {
    expect(REDIS_CONNECTION.enableOfflineQueue).toBe(false);
  });

  it('never stops trying to reconnect', () => {
    expect(REDIS_CONNECTION.retryStrategy(1_000)).toBe(10_000);
  });
});
