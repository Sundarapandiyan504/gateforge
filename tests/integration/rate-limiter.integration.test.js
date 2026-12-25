import { RedisContainer } from '@testcontainers/redis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRedisManager, loadRedisConfig } from '@gateforge/redis';
import {
  RateLimitFailureMode,
  RateLimitScope,
  TokenBucketScriptExecutor,
  buildRateLimitKey,
  wrapIoRedisClient,
} from '@gateforge/rate-limiter';

describe('Distributed rate limiter integration (Testcontainers Redis)', () => {
  /** @type {import('@testcontainers/redis').StartedRedisContainer | undefined} */
  let container;
  /** @type {import('@gateforge/redis').RedisManager | undefined} */
  let r1;
  /** @type {import('@gateforge/redis').RedisManager | undefined} */
  let r2;

  beforeAll(async () => {
    container = await new RedisContainer('redis:7-alpine').start();
    const config = loadRedisConfig({
      REDIS_HOST: container.getHost(),
      REDIS_PORT: String(container.getMappedPort(6379)),
      REDIS_DB: '0',
    });
    r1 = createRedisManager({ config });
    r2 = createRedisManager({ config });
  });

  afterAll(async () => {
    await Promise.all([r1?.close(), r2?.close()]);
    if (container) {
      await container.stop();
    }
  });

  it('enforces atomic quota across two shared Redis clients (1000 concurrent, capacity 100)', async () => {
    if (!r1 || !r2) {
      throw new Error('Redis managers not initialized');
    }
    const exec1 = new TokenBucketScriptExecutor({ client: wrapIoRedisClient(r1.client) });
    const exec2 = new TokenBucketScriptExecutor({ client: wrapIoRedisClient(r2.client) });

    /** @type {import('@gateforge/rate-limiter').RateLimitPolicy} */
    const policy = {
      policyId: 'atomic-test',
      enabled: true,
      scope: RateLimitScope.TENANT,
      capacity: 100,
      refillRate: 1,
      refillIntervalMs: 60_000,
      requestCost: 1,
      failureMode: RateLimitFailureMode.FAIL_CLOSED,
      operationTimeoutMs: 2000,
    };
    const key = buildRateLimitKey({ policy, routeId: 'orders', tenantId: 'tenant-concurrent' });

    const outcomes = await Promise.all(
      Array.from({ length: 1000 }, (_, i) =>
        (i % 2 === 0 ? exec1 : exec2).consume({ key, policy }),
      ),
    );
    const allowed = outcomes.filter((o) => o.allowed).length;
    const rejected = outcomes.filter((o) => !o.allowed).length;

    expect(allowed).toBe(100);
    expect(rejected).toBe(900);

    // Recover cleanly after SCRIPT FLUSH (NOSCRIPT)
    await r1.client.script('FLUSH');
    const afterFlush = await exec1.consume({ key, policy });
    expect(afterFlush.allowed).toBe(false);
  });
});
