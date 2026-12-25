import { describe, expect, it } from 'vitest';
import { RateLimitFailureMode, RateLimitScope } from '@gateforge/rate-limiter';
import { compareRateLimitImpact } from '../src/index.js';

/** @type {Record<string, import('@gateforge/rate-limiter').RateLimitPolicy>} */
const basePolicies = {
  'orders-quota': {
    policyId: 'orders-quota',
    enabled: true,
    scope: RateLimitScope.TENANT,
    capacity: 10,
    refillRate: 2,
    refillIntervalMs: 1000,
    requestCost: 1,
    failureMode: RateLimitFailureMode.FAIL_CLOSED,
    operationTimeoutMs: 250,
  },
};

describe('@gateforge/policy-core rate-limit impact preview', () => {
  it('blocks weakened quota policy (capacity, refill, failureMode)', () => {
    const result = compareRateLimitImpact({
      basePolicies,
      candidatePolicies: {
        'orders-quota': {
          ...basePolicies['orders-quota'],
          capacity: 1000,
          refillRate: 100,
          failureMode: RateLimitFailureMode.FAIL_OPEN,
        },
      },
    });
    expect(result.activationEligible).toBe(false);
    expect(result.regressions.some((r) => r.type === 'RATE_LIMIT_CAPACITY_INCREASED')).toBe(true);
    expect(result.regressions.some((r) => r.type === 'RATE_LIMIT_REFILL_INCREASED')).toBe(true);
    expect(result.regressions.some((r) => r.type === 'RATE_LIMIT_FAILURE_MODE_WEAKENED')).toBe(
      true,
    );
  });

  it('detects removed, disabled, and scope-changed rate-limit policies', () => {
    expect(
      compareRateLimitImpact({ basePolicies, candidatePolicies: {} }).regressions[0].type,
    ).toBe('RATE_LIMIT_REMOVED');

    expect(
      compareRateLimitImpact({
        basePolicies,
        candidatePolicies: {
          'orders-quota': { ...basePolicies['orders-quota'], enabled: false },
        },
      }).regressions[0].type,
    ).toBe('RATE_LIMIT_DISABLED');

    expect(
      compareRateLimitImpact({
        basePolicies,
        candidatePolicies: {
          'orders-quota': { ...basePolicies['orders-quota'], scope: RateLimitScope.IP_ADDRESS },
        },
      }).regressions[0].type,
    ).toBe('RATE_LIMIT_SCOPE_CHANGED');
  });

  it('allows explicitly approved quota increases as INFO', () => {
    const result = compareRateLimitImpact({
      basePolicies,
      candidatePolicies: {
        'orders-quota': {
          ...basePolicies['orders-quota'],
          capacity: 50,
          refillRate: 10,
        },
      },
      approvedIncreasePolicyIds: ['orders-quota'],
    });
    expect(result.activationEligible).toBe(true);
    expect(result.regressions.every((r) => r.severity === 'INFO')).toBe(true);
  });
});
