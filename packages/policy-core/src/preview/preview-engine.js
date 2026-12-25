import {
  RegressionCode,
  deduplicateFindings,
  detectConfigRegressions,
} from '../comparison/regression-detector.js';
import { evaluateFixtureRequest } from '../evaluator/evaluate-request.js';
import { validateFixtureSuite } from '../fixtures/fixture-schema.js';
import { computeEvidenceDigest } from '../reports/evidence-digest.js';
import {
  BLOCKING_POLICY_VERSION,
  EVALUATOR_VERSION,
  Severity,
  Verdict,
  buildRiskSummary,
  classifyVerdict,
} from '../risk/blocking-policy.js';

/**
 * Execute a deterministic, zero-side-effect Policy Impact Preview comparing baseline
 * (or null for first deployment) against a candidate configuration over a fixture suite.
 * @param {object} input
 * @param {string} input.tenantId
 * @param {string | null} input.baselineVersionId
 * @param {string | null} input.baselineDigest
 * @param {import('@gateforge/routing').CompiledGatewaySnapshot | null} input.baselineSnapshot
 * @param {Readonly<Record<string, import('@gateforge/authentication').RouteAuthPolicy>>} [input.baselineAuthPolicies]
 * @param {Readonly<Record<string, import('@gateforge/rate-limiter').RateLimitPolicy>>} [input.baselineRateLimitPolicies]
 * @param {Readonly<Record<string, import('../resilience-impact.js').ResiliencePolicySnapshot>>} [input.baselineResiliencePools]
 * @param {string} input.candidateVersionId
 * @param {string} input.candidateDigest
 * @param {import('@gateforge/routing').CompiledGatewaySnapshot} input.candidateSnapshot
 * @param {Readonly<Record<string, import('@gateforge/authentication').RouteAuthPolicy>>} [input.candidateAuthPolicies]
 * @param {Readonly<Record<string, import('@gateforge/rate-limiter').RateLimitPolicy>>} [input.candidateRateLimitPolicies]
 * @param {Readonly<Record<string, import('../resilience-impact.js').ResiliencePolicySnapshot>>} [input.candidateResiliencePools]
 * @param {string} input.fixtureSuiteVersionId
 * @param {string} input.fixtureSuiteDigest
 * @param {unknown} input.fixtureSuite
 * @param {string[]} [input.sensitiveRoutePaths]
 * @param {readonly string[]} [input.approvedIncreasePolicyIds]
 * @param {readonly string[]} [input.approvedPoolIds]
 * @param {number} [input.evalTimeMs]
 * @param {number} [input.timeoutMs]
 */
export function runPolicyImpactPreview({
  tenantId,
  baselineVersionId,
  baselineDigest,
  baselineSnapshot,
  baselineAuthPolicies = {},
  baselineRateLimitPolicies = {},
  baselineResiliencePools = {},
  candidateVersionId,
  candidateDigest,
  candidateSnapshot,
  candidateAuthPolicies = {},
  candidateRateLimitPolicies = {},
  candidateResiliencePools = {},
  fixtureSuiteVersionId,
  fixtureSuiteDigest,
  fixtureSuite,
  sensitiveRoutePaths = [],
  approvedIncreasePolicyIds = [],
  approvedPoolIds = [],
  evalTimeMs = 1_700_000_000_000,
  timeoutMs = 10_000,
}) {
  const startedAt = performance.now();
  const validation = validateFixtureSuite(fixtureSuite, {
    sensitiveRoutePaths,
    requireSecurityCoverage: true,
  });

  /** @type {import('../risk/blocking-policy.js').PreviewFinding[]} */
  const findings = [];
  let incomplete = false;
  let insufficientCoverage = false;

  if (!validation.valid || !validation.suite) {
    incomplete = true;
    for (const err of validation.errors) {
      findings.push({
        code: RegressionCode.INVALID_FIXTURE,
        severity: Severity.HIGH,
        blocking: true,
        routeId: null,
        fixtureId: null,
        scope: 'fixtureSuite',
        message: err,
        recommendation: 'Fix invalid or empty fixture suite before re-running preview.',
        baseline: null,
        candidate: null,
      });
    }
  }

  if (validation.coverageGaps.length > 0) {
    insufficientCoverage = true;
    for (const gap of validation.coverageGaps) {
      findings.push({
        code: RegressionCode.INSUFFICIENT_FIXTURE_COVERAGE,
        severity: Severity.HIGH,
        blocking: true,
        routeId: null,
        fixtureId: null,
        scope: 'fixtureSuite.coverage',
        message: gap,
        recommendation: 'Add negative security/authorization fixtures for sensitive routes.',
        baseline: null,
        candidate: null,
      });
    }
  }

  const firstDeployment = baselineSnapshot === null;
  if (firstDeployment) {
    findings.push({
      code: RegressionCode.BASELINE_UNAVAILABLE,
      severity: Severity.INFO,
      blocking: false,
      routeId: null,
      fixtureId: null,
      scope: 'baseline',
      message: 'No active baseline exists; evaluating as first deployment requiring human review.',
      recommendation:
        'Verify mandatory fixture expectations and obtain independent reviewer approval.',
      baseline: null,
      candidate: null,
    });
  } else {
    findings.push(
      ...detectConfigRegressions({
        baseSnapshot: baselineSnapshot,
        candidateSnapshot,
        baseAuthPolicies: baselineAuthPolicies,
        candidateAuthPolicies,
        baseRateLimitPolicies: baselineRateLimitPolicies,
        candidateRateLimitPolicies,
        baseResiliencePools: baselineResiliencePools,
        candidateResiliencePools,
        approvedIncreasePolicyIds,
        approvedPoolIds,
      }),
    );
  }

  let passedFixtures = 0;
  let failedFixtures = 0;
  let changedDecisions = 0;
  const fixtures = validation.suite?.fixtures ?? [];

  for (const fixture of fixtures) {
    if (performance.now() - startedAt > timeoutMs) {
      incomplete = true;
      findings.push({
        code: RegressionCode.EVALUATION_INCOMPLETE,
        severity: Severity.HIGH,
        blocking: true,
        routeId: null,
        fixtureId: fixture.id,
        scope: 'execution',
        message: `Preview evaluation exceeded timeout of ${timeoutMs}ms.`,
        recommendation: 'Reduce fixture count or increase bounded execution timeout.',
        baseline: null,
        candidate: null,
      });
      break;
    }

    const baseDecision = baselineSnapshot
      ? evaluateFixtureRequest({
          snapshot: baselineSnapshot,
          authPolicies: baselineAuthPolicies,
          rateLimitPolicies: baselineRateLimitPolicies,
          resiliencePools: baselineResiliencePools,
          fixture,
          evalTimeMs,
        })
      : null;

    const candDecision = evaluateFixtureRequest({
      snapshot: candidateSnapshot,
      authPolicies: candidateAuthPolicies,
      rateLimitPolicies: candidateRateLimitPolicies,
      resiliencePools: candidateResiliencePools,
      fixture,
      evalTimeMs,
    });

    if (baseDecision) {
      const changed =
        baseDecision.allowed !== candDecision.allowed ||
        baseDecision.statusCode !== candDecision.statusCode ||
        baseDecision.routeId !== candDecision.routeId ||
        baseDecision.upstreamId !== candDecision.upstreamId ||
        baseDecision.rateLimitDecision !== candDecision.rateLimitDecision;
      if (changed) {
        changedDecisions++;
        if (!baseDecision.allowed && candDecision.allowed) {
          findings.push({
            code: RegressionCode.AUTH_BYPASS,
            severity: Severity.CRITICAL,
            blocking: true,
            routeId: candDecision.routeId,
            fixtureId: fixture.id,
            scope: `fixtures.${fixture.id}`,
            message: `Previously denied request (${baseDecision.statusCode}) is now allowed (${candDecision.statusCode}).`,
            recommendation: 'Restore the authentication, authorization, or quota requirement.',
            baseline: { allowed: baseDecision.allowed, statusCode: baseDecision.statusCode },
            candidate: { allowed: candDecision.allowed, statusCode: candDecision.statusCode },
          });
        } else if (baseDecision.routeId !== candDecision.routeId) {
          findings.push({
            code: RegressionCode.ROUTE_SHADOWED,
            severity: Severity.HIGH,
            blocking: false,
            routeId: candDecision.routeId,
            fixtureId: fixture.id,
            scope: `fixtures.${fixture.id}`,
            message: `Route changed from "${baseDecision.routeId}" to "${candDecision.routeId}".`,
            recommendation: 'Verify route priority and path pattern changes.',
            baseline: { routeId: baseDecision.routeId, upstreamId: baseDecision.upstreamId },
            candidate: { routeId: candDecision.routeId, upstreamId: candDecision.upstreamId },
          });
        }
      }
    }

    let fixturePassed = true;
    const exp = fixture.expected;
    if (exp) {
      if (
        (exp.allowed !== undefined && candDecision.allowed !== exp.allowed) ||
        (exp.statusCode !== undefined && candDecision.statusCode !== exp.statusCode) ||
        (exp.routeId !== undefined && candDecision.routeId !== exp.routeId) ||
        (exp.upstreamId !== undefined && candDecision.upstreamId !== exp.upstreamId) ||
        (exp.rateLimitDecision !== undefined &&
          candDecision.rateLimitDecision !== exp.rateLimitDecision)
      ) {
        fixturePassed = false;
        findings.push({
          code: RegressionCode.MANDATORY_EXPECTATION_FAILED,
          severity: fixture.mandatory ? Severity.CRITICAL : Severity.MEDIUM,
          blocking: fixture.mandatory,
          routeId: candDecision.routeId,
          fixtureId: fixture.id,
          scope: `fixtures.${fixture.id}`,
          message: `Expectation mismatch for fixture "${fixture.id}".`,
          recommendation: 'Inspect candidate decision vs expected contract.',
          baseline: baseDecision
            ? { allowed: baseDecision.allowed, statusCode: baseDecision.statusCode }
            : null,
          candidate: {
            allowed: candDecision.allowed,
            statusCode: candDecision.statusCode,
            routeId: candDecision.routeId,
            upstreamId: candDecision.upstreamId,
            rateLimitDecision: candDecision.rateLimitDecision,
          },
        });
      }
    }

    if (fixturePassed) {
      passedFixtures++;
    } else {
      failedFixtures++;
    }
  }

  const deduped = deduplicateFindings(findings);
  const verdict = classifyVerdict(deduped, {
    incomplete,
    insufficientCoverage,
    firstDeployment,
  });
  const summary = buildRiskSummary(deduped, {
    totalFixtures: fixtures.length,
    passedFixtures,
    failedFixtures,
    changedDecisions,
  });
  const evidenceDigest = computeEvidenceDigest({
    tenantId,
    baselineVersionId,
    baselineDigest,
    candidateVersionId,
    candidateDigest,
    fixtureSuiteVersionId,
    fixtureSuiteDigest,
    evaluatorVersion: EVALUATOR_VERSION,
    blockingPolicyVersion: BLOCKING_POLICY_VERSION,
    findings: deduped,
    verdict,
  });

  return {
    status: /** @type {'COMPLETED'} */ ('COMPLETED'),
    verdict,
    evaluatorVersion: EVALUATOR_VERSION,
    blockingPolicyVersion: BLOCKING_POLICY_VERSION,
    summary,
    findings: deduped,
    evidenceDigest,
    activationEligible: verdict === Verdict.ELIGIBLE,
    sideEffects: {
      upstreamRequests: 0,
      redisMutations: 0,
    },
    durationMs: Number((performance.now() - startedAt).toFixed(3)),
  };
}
