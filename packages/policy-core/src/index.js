export {
  adaptPocConfigToSnapshot,
  compareAuthorizationImpact,
  compilePolicySnapshot,
  evaluateAuthorizedRouteDecision,
  evaluateRouteDecision,
} from './evaluator.js';
export { compareRateLimitImpact } from './rate-limit-impact.js';
export { compareResilienceImpact } from './resilience-impact.js';
export {
  MAX_FIXTURE_HEADER_COUNT,
  MAX_FIXTURES_PER_SUITE,
  fixtureIdentitySchema,
  fixtureSuiteSchema,
  requestFixtureSchema,
  validateFixtureSuite,
} from './fixtures/fixture-schema.js';
export { evaluateFixtureRequest } from './evaluator/evaluate-request.js';
export {
  RegressionCode,
  deduplicateFindings,
  detectConfigRegressions,
} from './comparison/regression-detector.js';
export {
  BLOCKING_POLICY_VERSION,
  EVALUATOR_VERSION,
  Severity,
  Verdict,
  buildRiskSummary,
  classifyVerdict,
} from './risk/blocking-policy.js';
export { computeEvidenceDigest, evaluateActivationEligibility } from './reports/evidence-digest.js';
export { runPolicyImpactPreview } from './preview/preview-engine.js';
