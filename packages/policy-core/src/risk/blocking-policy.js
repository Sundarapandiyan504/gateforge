export const Severity = Object.freeze({
  CRITICAL: 'CRITICAL',
  HIGH: 'HIGH',
  MEDIUM: 'MEDIUM',
  LOW: 'LOW',
  INFO: 'INFO',
});

export const Verdict = Object.freeze({
  BLOCKED: 'BLOCKED',
  REQUIRES_REVIEW: 'REQUIRES_REVIEW',
  ELIGIBLE: 'ELIGIBLE',
  INCONCLUSIVE: 'INCONCLUSIVE',
});

export const EVALUATOR_VERSION = '1.0.0';
export const BLOCKING_POLICY_VERSION = '1.0.0';

/**
 * @typedef {object} PreviewFinding
 * @property {string} code
 * @property {'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO'} severity
 * @property {boolean} blocking
 * @property {string | null} routeId
 * @property {string | null} fixtureId
 * @property {string} scope
 * @property {string} message
 * @property {string} recommendation
 * @property {Record<string, unknown> | null} baseline
 * @property {Record<string, unknown> | null} candidate
 */

/**
 * Determine the final activation verdict from findings using explicit blocking policy.
 * No numeric score can override a CRITICAL or blocking finding.
 * @param {readonly PreviewFinding[]} findings
 * @param {{ incomplete?: boolean, firstDeployment?: boolean, insufficientCoverage?: boolean }} [options]
 * @returns {'BLOCKED' | 'REQUIRES_REVIEW' | 'ELIGIBLE' | 'INCONCLUSIVE'}
 */
export function classifyVerdict(findings, options = {}) {
  if (options.incomplete || options.insufficientCoverage) {
    return Verdict.INCONCLUSIVE;
  }
  const hasBlocking = findings.some((f) => f.blocking || f.severity === Severity.CRITICAL);
  if (hasBlocking) {
    return Verdict.BLOCKED;
  }
  const needsReview =
    options.firstDeployment === true ||
    findings.some((f) => f.severity === Severity.HIGH || f.severity === Severity.MEDIUM);
  if (needsReview) {
    return Verdict.REQUIRES_REVIEW;
  }
  return Verdict.ELIGIBLE;
}

/**
 * Build deterministic risk summary counts from findings and fixture evaluation results.
 * @param {readonly PreviewFinding[]} findings
 * @param {{ totalFixtures: number, passedFixtures: number, failedFixtures: number, changedDecisions: number }} counts
 */
export function buildRiskSummary(findings, counts) {
  let criticalFindings = 0;
  let highFindings = 0;
  let mediumFindings = 0;
  let lowFindings = 0;
  let infoFindings = 0;
  let blockingFindings = 0;
  for (const f of findings) {
    if (f.severity === Severity.CRITICAL) criticalFindings++;
    else if (f.severity === Severity.HIGH) highFindings++;
    else if (f.severity === Severity.MEDIUM) mediumFindings++;
    else if (f.severity === Severity.LOW) lowFindings++;
    else infoFindings++;
    if (f.blocking) blockingFindings++;
  }
  return {
    totalFixtures: counts.totalFixtures,
    passedFixtures: counts.passedFixtures,
    failedFixtures: counts.failedFixtures,
    changedDecisions: counts.changedDecisions,
    criticalFindings,
    highFindings,
    mediumFindings,
    lowFindings,
    infoFindings,
    blockingFindings,
  };
}
