import { RedisContainer } from '@testcontainers/redis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRedisManager, loadRedisConfig } from '@gateforge/redis';

describe('Redis integration (Testcontainers)', () => {
  /** @type {import('@testcontainers/redis').StartedRedisContainer | undefined} */
  let container;
  /** @type {import('@gateforge/redis').RedisManager | undefined} */
  let manager;

  beforeAll(async () => {
    container = await new RedisContainer('redis:7-alpine').start();
    const config = loadRedisConfig({
      REDIS_HOST: container.getHost(),
      REDIS_PORT: String(container.getMappedPort(6379)),
      REDIS_DB: '0',
    });
    manager = createRedisManager({ config });
  });

  afterAll(async () => {
    if (manager) {
      await manager.close();
    }
    if (container) {
      await container.stop();
    }
  });

  it('connects and responds PONG on health check', async () => {
    if (!manager) {
      throw new Error('Redis manager not initialized');
    }
    const health = await manager.checkHealth(3000);
    expect(health.status).toBe('ok');
  });

  it('delivers messages over dedicated Pub/Sub connections', async () => {
    if (!manager) {
      throw new Error('Redis manager not initialized');
    }
    const pub = manager.getPublisher();
    const sub = manager.getSubscriber();
    await pub.connect();
    await sub.connect();

    const received = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Pub/Sub timeout')), 5000);
      sub.once('message', (channel, message) => {
        clearTimeout(timer);
        resolve({ channel, message });
      });
      sub.subscribe('gateforge:test', (err) => {
        if (err) {
          clearTimeout(timer);
          reject(err);
          return;
        }
        pub.publish('gateforge:test', 'hello').catch(reject);
      });
    });

    expect(received).toEqual({ channel: 'gateforge:test', message: 'hello' });
  });

  it('reports unavailable on unreachable Redis without throwing', async () => {
    const badManager = createRedisManager({
      config: loadRedisConfig({
        REDIS_HOST: '127.0.0.1',
        REDIS_PORT: '6399',
        REDIS_CONNECT_TIMEOUT_MS: '250',
        REDIS_COMMAND_TIMEOUT_MS: '250',
        REDIS_MAX_RETRIES: '0',
      }),
    });
    const health = await badManager.checkHealth(500);
    expect(health.status).toBe('unavailable');
    await badManager.close();
  });
});
