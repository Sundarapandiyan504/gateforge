import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ActiveHealthChecker,
  InstanceHealthState,
  InstanceHealthTracker,
  LoadBalanceStrategy,
  UpstreamPoolSelector,
  isUpstreamFailureOutcome,
} from '@gateforge/load-balancer';
import {
  CircuitBreaker,
  CircuitState,
  RequestDeadline,
  isRetryEligible,
} from '@gateforge/resilience';
import { createOrderService } from '../../examples/order-service/src/app.js';

/**
 * @param {ReturnType<typeof createOrderService>} app
 * @returns {Promise<string>}
 */
async function startSvc(app) {
  await app.listen({ host: '127.0.0.1', port: 0 });
  const addr = app.server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind port');
  }
  return `http://127.0.0.1:${addr.port}`;
}

describe('Phase 5 — 3-instance load balancing, health checks, circuit breaker & safe retries (HTTP)', () => {
  /** @type {ReturnType<typeof createOrderService>} */
  let s1;
  /** @type {ReturnType<typeof createOrderService>} */
  let s2;
  /** @type {ReturnType<typeof createOrderService>} */
  let s3;
  let o1 = '';
  let o2 = '';
  let o3 = '';

  beforeAll(async () => {
    s1 = createOrderService({ instanceId: 'order-1' });
    s2 = createOrderService({ instanceId: 'order-2' });
    s3 = createOrderService({ instanceId: 'order-3' });
    [o1, o2, o3] = await Promise.all([startSvc(s1), startSvc(s2), startSvc(s3)]);
  });

  afterAll(async () => {
    await Promise.all([s1.close(), s2.close(), s3.close()]);
  });

  it('distributes weighted traffic (5:3:2) across 3 real HTTP upstream instances', async () => {
    const selector = new UpstreamPoolSelector({
      pool: {
        id: 'order-service',
        strategy: LoadBalanceStrategy.WEIGHTED_ROUND_ROBIN,
        instances: [
          { id: 'order-1', origin: o1, weight: 5, enabled: true },
          { id: 'order-2', origin: o2, weight: 3, enabled: true },
          { id: 'order-3', origin: o3, weight: 2, enabled: true },
        ],
      },
    });

    /** @type {Record<string, number>} */
    const counts = { 'order-1': 0, 'order-2': 0, 'order-3': 0 };
    for (let i = 0; i < 50; i += 1) {
      const target = selector.select();
      if (!target) {
        throw new Error('No upstream selected');
      }
      const res = await fetch(`${target.origin}/orders/42`);
      expect(res.status).toBe(200);
      const id = (await res.json()).instanceId;
      counts[id] += 1;
    }

    expect(counts).toEqual({ 'order-1': 25, 'order-2': 15, 'order-3': 10 });
  });

  it('excludes unhealthy instance, retries safe GET on alternate instance, and blocks non-idempotent POST retry', async () => {
    const tracker = new InstanceHealthTracker({ failureThreshold: 1, recoveryThreshold: 1 });
    /** @type {Record<string, CircuitBreaker>} */
    const breakers = {
      'order-1': new CircuitBreaker({
        instanceId: 'order-1',
        failureThreshold: 2,
        openDurationMs: 5000,
      }),
      'order-2': new CircuitBreaker({
        instanceId: 'order-2',
        failureThreshold: 2,
        openDurationMs: 5000,
      }),
    };

    const selector = new UpstreamPoolSelector({
      pool: {
        id: 'retry-pool',
        strategy: LoadBalanceStrategy.ROUND_ROBIN,
        instances: [
          { id: 'order-1', origin: o1, weight: 1, enabled: true },
          { id: 'order-2', origin: o2, weight: 1, enabled: true },
        ],
      },
      healthTracker: tracker,
      canExecuteBreaker: (id) => breakers[id]?.canExecute() ?? true,
    });

    // Simulate order-1 returning 503 -> retry safe GET against order-2
    const deadline = new RequestDeadline(2000);
    const first = selector.select();
    expect(first?.id).toBe('order-1');
    const firstRes = await fetch(`${first?.origin}/simulate/error?code=503`);
    expect(isUpstreamFailureOutcome({ statusCode: firstRes.status })).toBe(true);
    tracker.recordFailure('order-1', 'passive');
    expect(tracker.getState('order-1')).toBe(InstanceHealthState.UNHEALTHY);

    const retryDecision = isRetryEligible({
      enabled: true,
      attempt: 1,
      maxAttempts: 2,
      method: 'GET',
      allowNonIdempotent: false,
      bodyReplayable: true,
      responseStarted: false,
      clientAborted: false,
      remainingDeadlineMs: deadline.remainingMs(),
      statusCode: firstRes.status,
    });
    expect(retryDecision.eligible).toBe(true);

    const alternate = selector.select(new Set(['order-1']));
    expect(alternate?.id).toBe('order-2');
    const secondRes = await fetch(`${alternate?.origin}/orders/42`);
    expect(secondRes.status).toBe(200);

    // Non-idempotent POST must NOT retry
    const postRetry = isRetryEligible({
      enabled: true,
      attempt: 1,
      maxAttempts: 2,
      method: 'POST',
      allowNonIdempotent: false,
      bodyReplayable: true,
      responseStarted: false,
      clientAborted: false,
      remainingDeadlineMs: deadline.remainingMs(),
      statusCode: 503,
    });
    expect(postRetry.eligible).toBe(false);

    // Active health check recovers order-1
    const checker = new ActiveHealthChecker({
      tracker,
      probeFn: async (origin, path) => (await fetch(`${origin}${path}`)).status,
    });
    checker.updateTargets([{ id: 'order-1', origin: o1 }]);
    await checker.runOnce();
    expect(tracker.getState('order-1')).toBe(InstanceHealthState.HEALTHY);
    expect(breakers['order-1'].state).toBe(CircuitState.CLOSED);
    checker.stop();
  });
});
