import { createHash } from 'node:crypto';
import { Verdict } from '../risk/blocking-policy.js';

/**
 * Recursively sort object keys for deterministic canonical JSON serialization.
 * @param {unknown} value
 * @returns {unknown}
 */
function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const key of Object.keys(/** @type {Record<string, unknown>} */ (value)).sort()) {
      out[key] = canonicalize(/** @type {Record<string, unknown>} */ (value)[key]);
    }
    return out;
  }
  return value;
}

/**
 * Compute deterministic SHA-256 evidence digest binding tenant, configs, fixtures,
 * evaluator version, blocking policy version, canonical findings, and verdict.
 * Volatile fields (runId, timestamps, durations) must NEVER be included here.
 * @param {object} input
 * @param {string} input.tenantId
 * @param {string | null} input.baselineVersionId
 * @param {string | null} input.baselineDigest
 * @param {string} input.candidateVersionId
 * @param {string} input.candidateDigest
 * @param {string} input.fixtureSuiteVersionId
 * @param {string} input.fixtureSuiteDigest
 * @param {string} input.evaluatorVersion
 * @param {string} input.blockingPolicyVersion
 * @param {readonly import('../risk/blocking-policy.js').PreviewFinding[]} input.findings
 * @param {string} input.verdict
 * @returns {string}
 */
export function computeEvidenceDigest(input) {
  const canonical = canonicalize({
    tenantId: input.tenantId,
    baselineVersionId: input.baselineVersionId,
    baselineDigest: input.baselineDigest,
    candidateVersionId: input.candidateVersionId,
    candidateDigest: input.candidateDigest,
    fixtureSuiteVersionId: input.fixtureSuiteVersionId,
    fixtureSuiteDigest: input.fixtureSuiteDigest,
    evaluatorVersion: input.evaluatorVersion,
    blockingPolicyVersion: input.blockingPolicyVersion,
    findings: input.findings,
    verdict: input.verdict,
  });
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/**
 * Determine whether a configuration version is currently eligible for activation
 * based on its latest completed preview run and exact evidence-bound approval.
 * @param {object} input
 * @param {{
 *   status: string,
 *   verdict: string | null,
 *   baselineDigest: string | null,
 *   candidateDigest: string,
 *   fixtureSuiteDigest: string,
 *   evaluatorVersion: string,
 *   blockingPolicyVersion: string,
 *   reportDigest: string | null,
 *   expiresAt: string | null,
 * } | null} input.previewRun
 * @param {{
 *   decision: string,
 *   evidenceDigest: string,
 *   candidateDigest: string,
 *   revokedAt: string | null,
 *   expiresAt: string | null,
 * } | null} input.approval
 * @param {string | null} input.currentBaselineDigest
 * @param {string} input.currentCandidateDigest
 * @param {string} input.currentFixtureSuiteDigest
 * @param {string} input.currentEvaluatorVersion
 * @param {string} input.currentBlockingPolicyVersion
 * @param {number} [input.nowMs]
 * @returns {{ eligible: boolean, reasons: string[] }}
 */
export function evaluateActivationEligibility({
  previewRun,
  approval,
  currentBaselineDigest,
  currentCandidateDigest,
  currentFixtureSuiteDigest,
  currentEvaluatorVersion,
  currentBlockingPolicyVersion,
  nowMs = Date.now(),
}) {
  /** @type {string[]} */
  const reasons = [];

  if (!previewRun) {
    return { eligible: false, reasons: ['PREVIEW_MISSING'] };
  }
  if (previewRun.status !== 'COMPLETED') {
    reasons.push('PREVIEW_NOT_COMPLETED');
  }
  if (previewRun.verdict === Verdict.BLOCKED) {
    reasons.push('VERDICT_BLOCKED');
  } else if (previewRun.verdict === Verdict.INCONCLUSIVE || !previewRun.verdict) {
    reasons.push('VERDICT_INCONCLUSIVE');
  }
  if (previewRun.expiresAt && new Date(previewRun.expiresAt).getTime() <= nowMs) {
    reasons.push('PREVIEW_EXPIRED');
  }
  if (previewRun.baselineDigest !== currentBaselineDigest) {
    reasons.push('BASELINE_STALE');
  }
  if (previewRun.candidateDigest !== currentCandidateDigest) {
    reasons.push('CANDIDATE_STALE');
  }
  if (previewRun.fixtureSuiteDigest !== currentFixtureSuiteDigest) {
    reasons.push('FIXTURE_SUITE_STALE');
  }
  if (previewRun.evaluatorVersion !== currentEvaluatorVersion) {
    reasons.push('EVALUATOR_VERSION_STALE');
  }
  if (previewRun.blockingPolicyVersion !== currentBlockingPolicyVersion) {
    reasons.push('BLOCKING_POLICY_STALE');
  }

  if (previewRun.verdict === Verdict.REQUIRES_REVIEW) {
    if (!approval) {
      reasons.push('APPROVAL_REQUIRED');
    } else if (approval.decision !== 'APPROVED') {
      reasons.push('APPROVAL_REJECTED');
    } else if (approval.revokedAt) {
      reasons.push('APPROVAL_REVOKED');
    } else if (approval.expiresAt && new Date(approval.expiresAt).getTime() <= nowMs) {
      reasons.push('APPROVAL_EXPIRED');
    } else if (
      approval.evidenceDigest !== previewRun.reportDigest ||
      approval.candidateDigest !== currentCandidateDigest
    ) {
      reasons.push('APPROVAL_STALE');
    }
  } else if (approval && approval.decision === 'REJECTED') {
    reasons.push('APPROVAL_REJECTED');
  } else if (approval && approval.revokedAt) {
    reasons.push('APPROVAL_REVOKED');
  }

  return { eligible: reasons.length === 0, reasons };
}
