import { Redis } from 'ioredis';
import { RedisService } from './redis.service';
import { redisTls } from './redis-tls';

describe('Redis connection', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv, NODE_ENV: 'production' };
    delete process.env.REDIS_URL;
    delete process.env.REDIS_TLS_URL;
    delete process.env.REDIS_HOST;
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  describe('RedisService local fallback', () => {
    let service: RedisService;

    beforeEach(() => {
      service = new RedisService(); // production without REDIS_HOST never connects by itself
    });
    afterEach(() => service.disconnect());

    it('forgets a token that another API instance deleted', async () => {
      jest.replaceProperty(service, 'status', 'ready');
      jest.spyOn(Redis.prototype, 'set').mockResolvedValue('OK');
      jest.spyOn(Redis.prototype, 'get').mockResolvedValue(null);

      await service.set('refresh-token:abc', '0:user-1', 'EX', 60);
      await expect(service.get('refresh-token:abc')).resolves.toBeNull();
    });

    it('keeps what was written while Redis was away, until Redis has a newer value', async () => {
      await service.set('key', 'offline', 'EX', 60);

      jest.replaceProperty(service, 'status', 'ready');
      jest.spyOn(Redis.prototype, 'get').mockResolvedValue(null);
      await expect(service.get('key')).resolves.toBe('offline');

      jest.spyOn(Redis.prototype, 'set').mockResolvedValue('OK');
      await service.set('key', 'online');
      await expect(service.get('key')).resolves.toBeNull();
    });
  });

  it.each([
    [{}, false],
    [{ REDIS_HOST: 'redis' }, false], // docker-compose service name
    [{ REDIS_HOST: 'example.upstash.io' }, true],
    [{ REDIS_URL: 'rediss://example.com:6379' }, true],
    [{ REDIS_URL: 'redis://redis:6379' }, false],
  ])('uses TLS for %j: %s', (env, expected) => {
    Object.assign(process.env, env);
    expect(redisTls() !== undefined).toBe(expected);
  });
});
