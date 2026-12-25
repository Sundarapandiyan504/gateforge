import { describe, expect, it } from 'vitest';
import { ConfigurationError, RedisError } from '@gateforge/contracts';
import { createRedisManager, describeRedisTarget, loadRedisConfig } from '../src/index.js';

describe('@gateforge/redis', () => {
  it('validates Redis config and omits passwords from target descriptions', () => {
    const config = loadRedisConfig({
      REDIS_HOST: 'redis.internal',
      REDIS_PORT: '6381',
      REDIS_PASSWORD: 'redis-secret-password',
      REDIS_DB: '2',
      REDIS_MAX_RETRIES: '3',
    });

    expect(config.REDIS_PORT).toBe(6381);
    expect(config.REDIS_DB).toBe(2);
    const desc = describeRedisTarget(config);
    expect(desc).toBe('redis://redis.internal:6381/2');
    expect(desc).not.toContain('redis-secret-password');
  });

  it('rejects invalid Redis database index and timeout', () => {
    expect(() => loadRedisConfig({ REDIS_DB: '99' })).toThrow(ConfigurationError);
    expect(() => loadRedisConfig({ REDIS_COMMAND_TIMEOUT_MS: '10' })).toThrow(ConfigurationError);
  });

  it('lazily creates Pub/Sub connections and shuts down cleanly', async () => {
    const config = loadRedisConfig({ REDIS_HOST: '127.0.0.1', REDIS_PORT: '6379' });
    const manager = createRedisManager({ config });
    expect(manager.client.options.enableOfflineQueue).toBe(false);
    expect(manager.client.options.lazyConnect).toBe(true);

    const pub1 = manager.getPublisher();
    const pub2 = manager.getPublisher();
    expect(pub1).toBe(pub2);

    await manager.close();
    await manager.close(); // idempotent

    expect(() => manager.getPublisher()).toThrow(RedisError);
    expect(() => manager.getSubscriber()).toThrow(RedisError);
    const health = await manager.checkHealth(100);
    expect(health.status).toBe('unavailable');
  });
});
