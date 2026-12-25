import { describe, expect, it, vi } from 'vitest';
import {
  RateLimitExceededError,
  RateLimiterUnavailableError,
  TimeoutError,
} from '@gateforge/contracts';
import {
  RateLimitFailureMode,
  RateLimitScope,
  TOKEN_SCALE,
  TokenBucketScriptExecutor,
  buildRateLimitHeaders,
  buildRateLimitKey,
  computeBucketTtlMs,
  createRateLimiter,
  evaluateTokenBucket,
  rateLimitPolicySchema,
} from '../src/index.js';

function makePolicy(overrides = {}) {
  return rateLimitPolicySchema.parse({
    policyId: 'orders-default',
    enabled: true,
    scope: RateLimitScope.TENANT,
    capacity: 5,
    refillRate: 2,
    refillIntervalMs: 1000,
    requestCost: 1,
    failureMode: RateLimitFailureMode.FAIL_CLOSED,
    operationTimeoutMs: 250,
    ...overrides,
  });
}

describe('@gateforge/rate-limiter — schema & pure token bucket', () => {
  it('rejects invalid policy configs where requestCost exceeds capacity or bounds violated', () => {
    expect(() => makePolicy({ capacity: 0 })).toThrow();
    expect(() => makePolicy({ refillRate: 0 })).toThrow();
    expect(() => makePolicy({ capacity: 2, requestCost: 3 })).toThrow();
    expect(() => makePolicy({ scope: 'INVALID_SCOPE' })).toThrow();
  });

  it('consumes, exhausts, refills, clamps to capacity, and handles backward clocks', () => {
    const policy = makePolicy({ capacity: 3, refillRate: 1, refillIntervalMs: 1000 });
    const t0 = 10_000;

    const r1 = evaluateTokenBucket({ policy, state: null, nowMs: t0 });
    expect(r1.decision.allowed).toBe(true);
    expect(r1.decision.remainingTokens).toBe(2);

    const r2 = evaluateTokenBucket({ policy, state: r1.nextState, nowMs: t0 });
    const r3 = evaluateTokenBucket({ policy, state: r2.nextState, nowMs: t0 });
    expect(r3.decision.allowed).toBe(true);
    expect(r3.decision.remainingTokens).toBe(0);

    const r4 = evaluateTokenBucket({ policy, state: r3.nextState, nowMs: t0 });
    expect(r4.decision.allowed).toBe(false);
    expect(r4.decision.reason).toBe('RATE_LIMITED');
    expect(r4.decision.retryAfterMs).toBe(1000);

    // Backward clock movement treated conservatively as 0 elapsed
    const back = evaluateTokenBucket({ policy, state: r3.nextState, nowMs: t0 - 5000 });
    expect(back.decision.allowed).toBe(false);

    // Partial refill (+1 token after 1s)
    const refilled = evaluateTokenBucket({ policy, state: r3.nextState, nowMs: t0 + 1000 });
    expect(refilled.decision.allowed).toBe(true);
    expect(refilled.decision.remainingTokens).toBe(0);

    // Huge elapsed time clamps strictly to capacity
    const clamped = evaluateTokenBucket({ policy, state: r3.nextState, nowMs: t0 + 1_000_000 });
    expect(clamped.decision.allowed).toBe(true);
    expect(clamped.decision.remainingTokens).toBe(2);
  });

  it('computes bounded idle expiration TTL and supports requestCost > 1', () => {
    const policy = makePolicy({
      capacity: 10,
      refillRate: 2,
      refillIntervalMs: 1000,
      requestCost: 4,
    });
    expect(computeBucketTtlMs(policy)).toBe(10_000);

    const r1 = evaluateTokenBucket({ policy, state: null, nowMs: 1000 });
    expect(r1.decision.allowed).toBe(true);
    expect(r1.decision.remainingTokens).toBe(6);

    const r2 = evaluateTokenBucket({ policy, state: r1.nextState, nowMs: 1000 });
    expect(r2.decision.remainingTokens).toBe(2);

    const r3 = evaluateTokenBucket({ policy, state: r2.nextState, nowMs: 1000 });
    expect(r3.decision.allowed).toBe(false);
    expect(r3.decision.retryAfterMs).toBe(1000);
  });

  it('builds stable, hashed, tenant-isolated Redis keys without raw secrets or replica IDs', () => {
    const tenantPolicy = makePolicy({ scope: RateLimitScope.TENANT });
    const keyA1 = buildRateLimitKey({ policy: tenantPolicy, routeId: 'r1', tenantId: 'tenant-a' });
    const keyA2 = buildRateLimitKey({ policy: tenantPolicy, routeId: 'r1', tenantId: 'tenant-a' });
    const keyB = buildRateLimitKey({ policy: tenantPolicy, routeId: 'r1', tenantId: 'tenant-b' });

    expect(keyA1).toBe(keyA2);
    expect(keyA1).not.toBe(keyB);
    expect(keyA1).not.toContain('tenant-a');
    expect(keyA1.length).toBeLessThan(120);

    const apiKeyPolicy = makePolicy({ scope: RateLimitScope.API_KEY });
    const rawSecret = 'gf_abc123_super_secret_raw_key';
    const keyApi = buildRateLimitKey({
      policy: apiKeyPolicy,
      routeId: 'r1',
      tenantId: 'tenant-a',
      credentialId: rawSecret,
    });
    expect(keyApi).not.toContain(rawSecret);

    expect(() =>
      buildRateLimitKey({ policy: tenantPolicy, routeId: 'r1', tenantId: null }),
    ).toThrow();
  });

  it('formats Retry-After and degraded fail-open response headers', () => {
    const limited = buildRateLimitHeaders({
      allowed: false,
      remainingTokens: 0,
      capacity: 10,
      retryAfterMs: 1200,
      resetAfterMs: 5000,
      reason: 'RATE_LIMITED',
    });
    expect(limited['retry-after']).toBe('2');
    expect(limited['x-ratelimit-limit']).toBe('10');
    expect(limited['x-ratelimit-remaining']).toBe('0');

    const degraded = buildRateLimitHeaders({
      allowed: true,
      remainingTokens: 10,
      capacity: 10,
      retryAfterMs: 0,
      resetAfterMs: 0,
      reason: 'FAIL_OPEN',
      degraded: true,
    });
    expect(degraded['x-gateforge-ratelimit-status']).toBe('degraded-fail-open');
  });
});

describe('@gateforge/rate-limiter — script executor & outage policies', () => {
  it('caches SHA, recovers once on NOSCRIPT, and never blindly retries timeouts', async () => {
    const scriptLoad = vi.fn(async () => 'sha-1');
    const evalsha = vi
      .fn()
      .mockRejectedValueOnce(new Error('NOSCRIPT No matching script'))
      .mockResolvedValueOnce([1, 4 * TOKEN_SCALE, 0, 500]);

    const onScriptReload = vi.fn();
    const executor = new TokenBucketScriptExecutor({
      client: { scriptLoad, evalsha },
      metrics: { onScriptReload },
    });

    const policy = makePolicy();
    const res = await executor.consume({ key: 'k1', policy });
    expect(res.allowed).toBe(true);
    expect(res.remainingTokens).toBe(4);
    expect(scriptLoad).toHaveBeenCalledTimes(2);
    expect(evalsha).toHaveBeenCalledTimes(2);
    expect(onScriptReload).toHaveBeenCalledTimes(2);

    // Timeout must NOT trigger retry
    const slowEval = vi.fn(() => new Promise((r) => setTimeout(() => r([1, 0, 0, 0]), 500)));
    const timeoutExecutor = new TokenBucketScriptExecutor({
      client: { scriptLoad: vi.fn(async () => 'sha-t'), evalsha: slowEval },
    });
    await expect(
      timeoutExecutor.consume({ key: 'k2', policy: makePolicy({ operationTimeoutMs: 50 }) }),
    ).rejects.toThrow(TimeoutError);
    expect(slowEval).toHaveBeenCalledTimes(1);
  });

  it('enforces FAIL_CLOSED (503) and explicit FAIL_OPEN (allow + warn + metric)', async () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const metrics = {
      onCheck: vi.fn(),
      onAllowed: vi.fn(),
      onRejected: vi.fn(),
      onFailClosed: vi.fn(),
      onFailOpen: vi.fn(),
      onDependencyFailure: vi.fn(),
    };

    const limiter = createRateLimiter({
      policies: {
        strict: makePolicy({ policyId: 'strict', failureMode: RateLimitFailureMode.FAIL_CLOSED }),
        open: makePolicy({ policyId: 'open', failureMode: RateLimitFailureMode.FAIL_OPEN }),
      },
      executor: {
        consume: async () => {
          throw new Error('Redis connection lost');
        },
      },
      logger,
      metrics,
    });

    await expect(
      limiter.checkRequest({ policyId: 'strict', routeId: 'r1', tenantId: 't1' }),
    ).rejects.toThrow(RateLimiterUnavailableError);
    expect(metrics.onFailClosed).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledTimes(1);

    const openRes = await limiter.checkRequest({ policyId: 'open', routeId: 'r1', tenantId: 't1' });
    expect(openRes.decision.allowed).toBe(true);
    expect(openRes.decision.degraded).toBe(true);
    expect(metrics.onFailOpen).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('throws RateLimitExceededError (429) when bucket is exhausted', async () => {
    const limiter = createRateLimiter({
      policies: { strict: makePolicy({ policyId: 'strict' }) },
      executor: {
        consume: async () => ({
          allowed: false,
          remainingTokens: 0,
          capacity: 5,
          retryAfterMs: 1000,
          resetAfterMs: 2500,
          reason: 'RATE_LIMITED',
        }),
      },
    });

    await expect(
      limiter.checkRequest({ policyId: 'strict', routeId: 'r1', tenantId: 't1' }),
    ).rejects.toThrow(RateLimitExceededError);
  });
});
