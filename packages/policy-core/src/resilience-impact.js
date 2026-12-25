/**
 * @typedef {object} ResiliencePolicySnapshot
 * @property {string} poolId
 * @property {Readonly<Record<string, { weight: number, enabled: boolean }>>} instances
 * @property {boolean} healthCheckEnabled
 * @property {boolean} circuitBreakerEnabled
 * @property {number} retryMaxAttempts
 * @property {boolean} retryAllowNonIdempotent
 * @property {number} requestDeadlineMs
 */

/**
 * @typedef {object} ResilienceRegressionFinding
 * @property {string} type
 * @property {'CRITICAL' | 'HIGH' | 'INFO'} severity
 * @property {string} scope
 * @property {string} message
 */

/**
 * Compare base and candidate upstream resilience configurations offline without contacting
 * real upstreams or mutating live health/circuit-breaker state.
 * @param {object} options
 * @param {Readonly<Record<string, ResiliencePolicySnapshot>>} options.basePools
 * @param {Readonly<Record<string, ResiliencePolicySnapshot>>} options.candidatePools
 * @param {readonly string[]} [options.approvedPoolIds]
 * @returns {{ activationEligible: boolean, regressions: ResilienceRegressionFinding[] }}
 */
export function compareResilienceImpact({ basePools, candidatePools, approvedPoolIds = [] }) {
  const approved = new Set(approvedPoolIds);
  /** @type {ResilienceRegressionFinding[]} */
  const regressions = [];

  for (const [poolId, base] of Object.entries(basePools)) {
    const candidate = candidatePools[poolId];
    const isApproved = approved.has(poolId);

    if (!candidate) {
      regressions.push({
        type: 'UPSTREAM_POOL_REMOVED',
        severity: 'CRITICAL',
        scope: `upstreamPools.${poolId}`,
        message: `Upstream pool "${poolId}" was removed.`,
      });
      continue;
    }

    for (const [instId, baseInst] of Object.entries(base.instances)) {
      const candInst = candidate.instances[instId];
      if (!candInst) {
        regressions.push({
          type: 'UPSTREAM_INSTANCE_REMOVED',
          severity: isApproved ? 'INFO' : 'HIGH',
          scope: `upstreamPools.${poolId}.${instId}`,
          message: `Instance "${instId}" removed from pool "${poolId}".`,
        });
      } else if (candInst.weight !== baseInst.weight) {
        regressions.push({
          type: 'TRAFFIC_WEIGHT_CHANGED',
          severity: isApproved ? 'INFO' : 'HIGH',
          scope: `upstreamPools.${poolId}.${instId}`,
          message: `Weight changed from ${baseInst.weight} to ${candInst.weight}.`,
        });
      }
    }

    if (base.healthCheckEnabled && !candidate.healthCheckEnabled) {
      regressions.push({
        type: 'HEALTH_CHECK_DISABLED',
        severity: 'CRITICAL',
        scope: `upstreamPools.${poolId}`,
        message: `Active health checking disabled on pool "${poolId}".`,
      });
    }

    if (base.circuitBreakerEnabled && !candidate.circuitBreakerEnabled) {
      regressions.push({
        type: 'CIRCUIT_BREAKER_DISABLED',
        severity: 'CRITICAL',
        scope: `upstreamPools.${poolId}`,
        message: `Circuit breaker disabled on pool "${poolId}".`,
      });
    }

    if (candidate.retryMaxAttempts > base.retryMaxAttempts) {
      regressions.push({
        type: 'RETRY_ATTEMPTS_INCREASED',
        severity: isApproved ? 'INFO' : 'HIGH',
        scope: `upstreamPools.${poolId}`,
        message: `Retry attempts increased from ${base.retryMaxAttempts} to ${candidate.retryMaxAttempts}.`,
      });
    }

    if (!base.retryAllowNonIdempotent && candidate.retryAllowNonIdempotent) {
      regressions.push({
        type: 'UNSAFE_NON_IDEMPOTENT_RETRY_ENABLED',
        severity: 'CRITICAL',
        scope: `upstreamPools.${poolId}`,
        message: `Non-idempotent request retries enabled on pool "${poolId}".`,
      });
    }

    if (candidate.requestDeadlineMs !== base.requestDeadlineMs) {
      regressions.push({
        type: 'REQUEST_DEADLINE_CHANGED',
        severity: isApproved ? 'INFO' : 'HIGH',
        scope: `upstreamPools.${poolId}`,
        message: `Overall deadline changed from ${base.requestDeadlineMs}ms to ${candidate.requestDeadlineMs}ms.`,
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
