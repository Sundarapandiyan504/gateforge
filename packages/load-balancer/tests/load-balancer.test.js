import { describe, expect, it, vi } from 'vitest';
import {
  ActiveHealthChecker,
  InstanceHealthState,
  InstanceHealthTracker,
  LoadBalanceStrategy,
  RoundRobinBalancer,
  SmoothWeightedRoundRobinBalancer,
  UpstreamPoolSelector,
  isUpstreamFailureOutcome,
} from '../src/index.js';

describe('@gateforge/load-balancer — algorithms', () => {
  it('distributes sequentially with RoundRobinBalancer', () => {
    const rr = new RoundRobinBalancer();
    const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const picks = Array.from({ length: 6 }, () => rr.select(list)?.id);
    expect(picks).toEqual(['a', 'b', 'c', 'a', 'b', 'c']);
    expect(rr.select([])).toBeNull();
  });

  it('distributes proportionally with SmoothWeightedRoundRobinBalancer (5:3:2)', () => {
    const swrr = new SmoothWeightedRoundRobinBalancer();
    const list = [
      { id: 'order-1', weight: 5 },
      { id: 'order-2', weight: 3 },
      { id: 'order-3', weight: 2 },
    ];
    /** @type {Record<string, number>} */
    const counts = { 'order-1': 0, 'order-2': 0, 'order-3': 0 };
    for (let i = 0; i < 100; i += 1) {
      const picked = swrr.select(list);
      if (picked) {
        counts[picked.id] += 1;
      }
    }
    expect(counts).toEqual({ 'order-1': 50, 'order-2': 30, 'order-3': 20 });
  });
});

describe('@gateforge/load-balancer — health tracking & pool selection', () => {
  it('classifies upstream failures without counting auth/quota/client aborts', () => {
    expect(isUpstreamFailureOutcome({ errorCode: 'ECONNREFUSED' })).toBe(true);
    expect(isUpstreamFailureOutcome({ errorCode: 'UND_ERR_HEADERS_TIMEOUT' })).toBe(true);
    expect(isUpstreamFailureOutcome({ statusCode: 503 })).toBe(true);
    expect(isUpstreamFailureOutcome({ statusCode: 401 })).toBe(false);
    expect(isUpstreamFailureOutcome({ statusCode: 403 })).toBe(false);
    expect(isUpstreamFailureOutcome({ statusCode: 429 })).toBe(false);
    expect(isUpstreamFailureOutcome({ errorCode: 'ECONNRESET', clientAborted: true })).toBe(false);
  });

  it('transitions UNKNOWN -> UNHEALTHY -> HEALTHY via thresholds and excludes unhealthy/disabled/draining', () => {
    const tracker = new InstanceHealthTracker({ failureThreshold: 2, recoveryThreshold: 2 });
    const selector = new UpstreamPoolSelector({
      pool: {
        id: 'orders',
        strategy: LoadBalanceStrategy.WEIGHTED_ROUND_ROBIN,
        instances: [
          { id: 'i1', origin: 'http://o1:4000', weight: 5, enabled: true },
          { id: 'i2', origin: 'http://o2:4000', weight: 3, enabled: true },
          { id: 'i3', origin: 'http://o3:4000', weight: 2, enabled: false },
        ],
      },
      healthTracker: tracker,
    });

    // Fail i1 twice -> UNHEALTHY
    tracker.recordFailure('i1', 'passive');
    expect(tracker.getState('i1')).toBe(InstanceHealthState.UNKNOWN);
    tracker.recordFailure('i1', 'passive');
    expect(tracker.getState('i1')).toBe(InstanceHealthState.UNHEALTHY);

    // Only i2 eligible now (i1 unhealthy, i3 disabled)
    expect(selector.select()?.id).toBe('i2');
    expect(selector.select(new Set(['i2']))).toBeNull();

    // Recover i1 with 2 successes
    tracker.recordSuccess('i1', 'active');
    expect(tracker.getState('i1')).toBe(InstanceHealthState.UNHEALTHY);
    tracker.recordSuccess('i1', 'active');
    expect(tracker.getState('i1')).toBe(InstanceHealthState.HEALTHY);

    // Draining instance excluded
    tracker.setState('i1', InstanceHealthState.DRAINING);
    expect(selector.select()?.id).toBe('i2');
  });

  it('runs non-overlapping active health probes and stops cleanly', async () => {
    const tracker = new InstanceHealthTracker({ failureThreshold: 1, recoveryThreshold: 1 });
    const probeFn = vi.fn(async (origin) => (origin.includes('good') ? 200 : 503));
    const checker = new ActiveHealthChecker({
      tracker,
      probeFn,
      maxConcurrency: 2,
    });
    checker.updateTargets([
      { id: 'good', origin: 'http://good:4000' },
      { id: 'bad', origin: 'http://bad:4000' },
    ]);

    await checker.runOnce();
    expect(tracker.getState('good')).toBe(InstanceHealthState.HEALTHY);
    expect(tracker.getState('bad')).toBe(InstanceHealthState.UNHEALTHY);
    checker.stop();
  });
});
