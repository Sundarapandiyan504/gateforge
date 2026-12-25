import { describe, expect, it } from 'vitest';
import { compareResilienceImpact } from '../src/index.js';

const basePools = {
  orders: {
    poolId: 'orders',
    instances: {
      'order-1': { weight: 5, enabled: true },
      'order-2': { weight: 3, enabled: true },
    },
    healthCheckEnabled: true,
    circuitBreakerEnabled: true,
    retryMaxAttempts: 2,
    retryAllowNonIdempotent: false,
    requestDeadlineMs: 3000,
  },
};

describe('@gateforge/policy-core resilience impact preview', () => {
  it('blocks unsafe resilience regressions', () => {
    const res = compareResilienceImpact({
      basePools,
      candidatePools: {
        orders: {
          ...basePools.orders,
          instances: { 'order-1': { weight: 10, enabled: true } },
          healthCheckEnabled: false,
          circuitBreakerEnabled: false,
          retryMaxAttempts: 5,
          retryAllowNonIdempotent: true,
          requestDeadlineMs: 10_000,
        },
      },
    });
    expect(res.activationEligible).toBe(false);
    const types = res.regressions.map((r) => r.type);
    expect(types).toContain('UPSTREAM_INSTANCE_REMOVED');
    expect(types).toContain('TRAFFIC_WEIGHT_CHANGED');
    expect(types).toContain('HEALTH_CHECK_DISABLED');
    expect(types).toContain('CIRCUIT_BREAKER_DISABLED');
    expect(types).toContain('RETRY_ATTEMPTS_INCREASED');
    expect(types).toContain('UNSAFE_NON_IDEMPOTENT_RETRY_ENABLED');
    expect(types).toContain('REQUEST_DEADLINE_CHANGED');
  });

  it('allows explicitly approved weight/deadline changes', () => {
    const res = compareResilienceImpact({
      basePools,
      candidatePools: {
        orders: {
          ...basePools.orders,
          instances: {
            'order-1': { weight: 7, enabled: true },
            'order-2': { weight: 3, enabled: true },
          },
          requestDeadlineMs: 4000,
        },
      },
      approvedPoolIds: ['orders'],
    });
    expect(res.activationEligible).toBe(true);
    expect(res.regressions.every((r) => r.severity === 'INFO')).toBe(true);
  });
});
