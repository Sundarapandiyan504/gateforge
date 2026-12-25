import { Decision, OutagePolicy, canonicalDigest, evaluatePolicy } from './evaluator.js';

/**
 * Categories of behavioral regressions flagged by Policy Impact Preview.
 */
export const RegressionType = Object.freeze({
  AUTH_BYPASS: 'AUTH_BYPASS',
  ROUTE_CHANGED: 'ROUTE_CHANGED',
  QUOTA_WEAKENED: 'QUOTA_WEAKENED',
  RETRY_UNSAFE: 'RETRY_UNSAFE',
  MANDATORY_EXPECTATION_FAILED: 'MANDATORY_EXPECTATION_FAILED',
});

/**
 * @typedef {import('./evaluator.js').GatewayConfig} GatewayConfig
 * @typedef {import('./evaluator.js').RequestFixture} RequestFixture
 * @typedef {import('./evaluator.js').EvaluationDecision} EvaluationDecision
 */

/**
 * @typedef {object} RegressionFinding
 * @property {string} type
 * @property {'CRITICAL' | 'HIGH' | 'MEDIUM'} severity
 * @property {string} scope
 * @property {string} message
 */

/**
 * @typedef {object} FixtureComparison
 * @property {string} fixture
 * @property {boolean} mandatory
 * @property {boolean} passed
 * @property {EvaluationDecision} base
 * @property {EvaluationDecision} candidate
 * @property {string[]} changes
 */

/**
 * @typedef {object} PreviewReport
 * @property {string} baseVersion
 * @property {string} candidateVersion
 * @property {string} baseDigest
 * @property {string} candidateDigest
 * @property {string} fixtureSuiteDigest
 * @property {string} engineVersion
 * @property {number} totalFixtures
 * @property {number} passedFixtures
 * @property {number} failedFixtures
 * @property {number} upstreamCallsMade
 * @property {boolean} activationEligible
 * @property {RegressionFinding[]} regressions
 * @property {FixtureComparison[]} comparisons
 */

export const ENGINE_VERSION = '0.1.0-poc';

/**
 * Compare a base configuration and candidate configuration against synthetic fixtures.
 * @param {GatewayConfig} baseConfig
 * @param {GatewayConfig} candidateConfig
 * @param {RequestFixture[]} fixtures
 * @returns {PreviewReport}
 */
export function compareConfigurations(baseConfig, candidateConfig, fixtures) {
  /** @type {FixtureComparison[]} */
  const comparisons = [];
  /** @type {RegressionFinding[]} */
  const regressions = [];

  for (const [policyName, basePolicy] of Object.entries(baseConfig.rateLimits)) {
    const candidatePolicy = candidateConfig.rateLimits[policyName];
    if (!candidatePolicy) {
      regressions.push({
        type: RegressionType.QUOTA_WEAKENED,
        severity: 'HIGH',
        scope: `rateLimits.${policyName}`,
        message: `Rate limit policy "${policyName}" was removed.`,
      });
      continue;
    }
    if (candidatePolicy.burst > basePolicy.burst) {
      regressions.push({
        type: RegressionType.QUOTA_WEAKENED,
        severity: 'HIGH',
        scope: `rateLimits.${policyName}`,
        message: `Burst capacity increased from ${basePolicy.burst} to ${candidatePolicy.burst}.`,
      });
    }
    if (candidatePolicy.refillPerSecond > basePolicy.refillPerSecond) {
      regressions.push({
        type: RegressionType.QUOTA_WEAKENED,
        severity: 'HIGH',
        scope: `rateLimits.${policyName}`,
        message: `Refill rate increased from ${basePolicy.refillPerSecond}/s to ${candidatePolicy.refillPerSecond}/s.`,
      });
    }
    if (
      basePolicy.outagePolicy === OutagePolicy.FAIL_CLOSED &&
      candidatePolicy.outagePolicy === OutagePolicy.FAIL_OPEN
    ) {
      regressions.push({
        type: RegressionType.QUOTA_WEAKENED,
        severity: 'CRITICAL',
        scope: `rateLimits.${policyName}`,
        message: `Outage policy weakened from fail_closed to fail_open.`,
      });
    }
  }

  let passedFixtures = 0;
  let failedFixtures = 0;

  for (const fixture of fixtures) {
    const base = evaluatePolicy(baseConfig, fixture.request);
    const candidate = evaluatePolicy(candidateConfig, fixture.request);
    /** @type {string[]} */
    const changes = [];

    if (base.decision !== candidate.decision || base.statusCode !== candidate.statusCode) {
      changes.push(
        `decision:${base.decision}(${base.statusCode})->${candidate.decision}(${candidate.statusCode})`,
      );
    }
    if (base.upstreamPool !== candidate.upstreamPool) {
      changes.push(`upstream:${base.upstreamPool}->${candidate.upstreamPool}`);
      regressions.push({
        type: RegressionType.ROUTE_CHANGED,
        severity: 'HIGH',
        scope: fixture.name,
        message: `Request routed from "${base.upstreamPool}" to "${candidate.upstreamPool}".`,
      });
    }
    if (base.decision === Decision.DENY && candidate.decision === Decision.ALLOW) {
      regressions.push({
        type: RegressionType.AUTH_BYPASS,
        severity: 'CRITICAL',
        scope: fixture.name,
        message: `Previously denied request (${base.statusCode} ${base.reason}) became ALLOW (${candidate.statusCode}).`,
      });
    }
    if (
      candidate.maxRetryAttempts > base.maxRetryAttempts &&
      fixture.request.method.toUpperCase() === 'POST'
    ) {
      regressions.push({
        type: RegressionType.RETRY_UNSAFE,
        severity: 'HIGH',
        scope: fixture.name,
        message: `Unsafe POST retry count increased from ${base.maxRetryAttempts} to ${candidate.maxRetryAttempts}.`,
      });
    }

    const expectedUpstreamMatches =
      fixture.expected.upstreamPool === undefined ||
      candidate.upstreamPool === fixture.expected.upstreamPool;
    const expectedRetryMatches =
      fixture.expected.maxRetryAttempts === undefined ||
      candidate.maxRetryAttempts <= fixture.expected.maxRetryAttempts;

    const passed =
      candidate.decision === fixture.expected.decision &&
      candidate.statusCode === fixture.expected.statusCode &&
      expectedUpstreamMatches &&
      expectedRetryMatches;

    if (passed) {
      passedFixtures += 1;
    } else {
      failedFixtures += 1;
      if (fixture.mandatory) {
        regressions.push({
          type: RegressionType.MANDATORY_EXPECTATION_FAILED,
          severity: 'CRITICAL',
          scope: fixture.name,
          message: `Expected ${fixture.expected.decision}(${fixture.expected.statusCode}, pool=${fixture.expected.upstreamPool ?? '*'}) but got ${candidate.decision}(${candidate.statusCode}, pool=${candidate.upstreamPool}).`,
        });
      }
    }

    comparisons.push({
      fixture: fixture.name,
      mandatory: fixture.mandatory,
      passed,
      base,
      candidate,
      changes,
    });
  }

  const hasBlockingRegression = regressions.some(
    (finding) => finding.severity === 'CRITICAL' || finding.severity === 'HIGH',
  );

  return {
    baseVersion: baseConfig.version,
    candidateVersion: candidateConfig.version,
    baseDigest: canonicalDigest(baseConfig),
    candidateDigest: canonicalDigest(candidateConfig),
    fixtureSuiteDigest: canonicalDigest(fixtures),
    engineVersion: ENGINE_VERSION,
    totalFixtures: fixtures.length,
    passedFixtures,
    failedFixtures,
    upstreamCallsMade: 0,
    activationEligible: failedFixtures === 0 && !hasBlockingRegression,
    regressions,
    comparisons,
  };
}
