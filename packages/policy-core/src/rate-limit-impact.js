import { RateLimitFailureMode } from '@gateforge/rate-limiter';

/**
 * @typedef {object} RateLimitRegressionFinding
 * @property {string} type
 * @property {'CRITICAL' | 'HIGH' | 'INFO'} severity
 * @property {string} scope
 * @property {string} message
 */

/**
 * Compare base and candidate rate-limit policies to detect unintentional quota weakening.
 * Policies listed in `approvedIncreasePolicyIds` report expected quota increases as INFO
 * rather than blocking activation.
 * @param {object} options
 * @param {Readonly<Record<string, import('@gateforge/rate-limiter').RateLimitPolicy>>} options.basePolicies
 * @param {Readonly<Record<string, import('@gateforge/rate-limiter').RateLimitPolicy>>} options.candidatePolicies
 * @param {readonly string[]} [options.approvedIncreasePolicyIds]
 * @returns {{ activationEligible: boolean, regressions: RateLimitRegressionFinding[] }}
 */
export function compareRateLimitImpact({
  basePolicies,
  candidatePolicies,
  approvedIncreasePolicyIds = [],
}) {
  const approvedSet = new Set(approvedIncreasePolicyIds);
  /** @type {RateLimitRegressionFinding[]} */
  const regressions = [];

  for (const [policyId, base] of Object.entries(basePolicies)) {
    const candidate = candidatePolicies[policyId];
    const isApproved = approvedSet.has(policyId);

    if (!candidate) {
      regressions.push({
        type: 'RATE_LIMIT_REMOVED',
        severity: 'CRITICAL',
        scope: `rateLimits.${policyId}`,
        message: `Rate-limit policy "${policyId}" was removed.`,
      });
      continue;
    }

    if (base.enabled && !candidate.enabled) {
      regressions.push({
        type: 'RATE_LIMIT_DISABLED',
        severity: 'CRITICAL',
        scope: `rateLimits.${policyId}`,
        message: `Rate-limit policy "${policyId}" was disabled.`,
      });
      continue;
    }

    if (candidate.scope !== base.scope) {
      regressions.push({
        type: 'RATE_LIMIT_SCOPE_CHANGED',
        severity: 'HIGH',
        scope: `rateLimits.${policyId}`,
        message: `Quota scope changed from ${base.scope} to ${candidate.scope}.`,
      });
    }

    if (candidate.capacity > base.capacity) {
      regressions.push({
        type: 'RATE_LIMIT_CAPACITY_INCREASED',
        severity: isApproved ? 'INFO' : 'HIGH',
        scope: `rateLimits.${policyId}`,
        message: isApproved
          ? `Approved capacity increase from ${base.capacity} to ${candidate.capacity}.`
          : `Burst capacity increased from ${base.capacity} to ${candidate.capacity}.`,
      });
    }

    const baseRatePerSec = (base.refillRate * 1000) / base.refillIntervalMs;
    const candRatePerSec = (candidate.refillRate * 1000) / candidate.refillIntervalMs;
    if (candRatePerSec > baseRatePerSec) {
      regressions.push({
        type: 'RATE_LIMIT_REFILL_INCREASED',
        severity: isApproved ? 'INFO' : 'HIGH',
        scope: `rateLimits.${policyId}`,
        message: isApproved
          ? `Approved refill rate increase from ${baseRatePerSec.toFixed(2)}/s to ${candRatePerSec.toFixed(2)}/s.`
          : `Refill rate increased from ${baseRatePerSec.toFixed(2)}/s to ${candRatePerSec.toFixed(2)}/s.`,
      });
    }

    if (candidate.requestCost < base.requestCost) {
      regressions.push({
        type: 'RATE_LIMIT_COST_REDUCED',
        severity: isApproved ? 'INFO' : 'HIGH',
        scope: `rateLimits.${policyId}`,
        message: `Request cost reduced from ${base.requestCost} to ${candidate.requestCost}.`,
      });
    }

    if (
      base.failureMode === RateLimitFailureMode.FAIL_CLOSED &&
      candidate.failureMode === RateLimitFailureMode.FAIL_OPEN
    ) {
      regressions.push({
        type: 'RATE_LIMIT_FAILURE_MODE_WEAKENED',
        severity: 'CRITICAL',
        scope: `rateLimits.${policyId}`,
        message: `Failure mode weakened from FAIL_CLOSED to FAIL_OPEN.`,
      });
    }
  }

  const hasBlocking = regressions.some(
    (finding) => finding.severity === 'CRITICAL' || finding.severity === 'HIGH',
  );
  return {
    activationEligible: !hasBlocking,
    regressions,
  };
}
