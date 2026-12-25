import { describe, expect, it } from 'vitest';
import { AuthMode } from '@gateforge/authentication';
import { RateLimitFailureMode, RateLimitScope } from '@gateforge/rate-limiter';
import {
  BLOCKING_POLICY_VERSION,
  EVALUATOR_VERSION,
  RegressionCode,
  Verdict,
  compilePolicySnapshot,
  evaluateActivationEligibility,
  evaluateFixtureRequest,
  requestFixtureSchema,
  runPolicyImpactPreview,
  validateFixtureSuite,
} from '../src/index.js';

/** @param {Array<Record<string, unknown>>} [extraRoutes] */
function makeBaseConfig(extraRoutes = []) {
  return {
    version: '1.0.0',
    defaults: {
      requestTimeoutMs: 5000,
      connectTimeoutMs: 2000,
      maxBodyBytes: 1_048_576,
      allowedUpstreamOrigins: ['http://payments:4003', 'http://orders:4002'],
      trustProxyHeaders: false,
    },
    upstreams: [
      {
        id: 'payments-pool',
        baseUrl: 'http://payments:4003',
        enabled: true,
        timeoutMs: 5000,
        connectTimeoutMs: 2000,
        maxConnections: 16,
        keepAliveTimeoutMs: 30000,
      },
      {
        id: 'orders-pool',
        baseUrl: 'http://orders:4002',
        enabled: true,
        timeoutMs: 5000,
        connectTimeoutMs: 2000,
        maxConnections: 16,
        keepAliveTimeoutMs: 30000,
      },
    ],
    routes: [
      {
        id: 'payment-route',
        name: 'Payments',
        enabled: true,
        methods: ['POST'],
        host: 'api.gateforge.local',
        matchType: 'exact',
        pathPattern: '/api/payments',
        priority: 100,
        upstreamId: 'payments-pool',
        policyRefs: { auth: 'payments-auth', rateLimit: 'payments-rl' },
      },
      {
        id: 'orders-route',
        name: 'Orders',
        enabled: true,
        methods: ['GET'],
        host: 'api.gateforge.local',
        matchType: 'exact',
        pathPattern: '/api/orders',
        priority: 100,
        upstreamId: 'orders-pool',
        policyRefs: { auth: 'orders-auth' },
      },
      ...extraRoutes,
    ],
  };
}

/** @type {Record<string, import('@gateforge/authentication').RouteAuthPolicy>} */
const baseAuthPolicies = {
  'payments-auth': {
    mode: AuthMode.JWT,
    requiredRoles: ['admin'],
    requiredScopes: ['payments:write'],
    allowedTenants: ['tenant-a'],
    forwardedHeaders: ['x-gateforge-tenant-id', 'x-gateforge-principal', 'x-gateforge-auth-type'],
  },
  'orders-auth': {
    mode: AuthMode.JWT,
    requiredRoles: [],
    requiredScopes: ['orders:read'],
    allowedTenants: ['tenant-a'],
    forwardedHeaders: ['x-gateforge-tenant-id', 'x-gateforge-principal', 'x-gateforge-auth-type'],
  },
};

/** @type {Record<string, import('@gateforge/rate-limiter').RateLimitPolicy>} */
const baseRateLimitPolicies = {
  'payments-rl': {
    policyId: 'payments-rl',
    enabled: true,
    scope: RateLimitScope.TENANT,
    capacity: 100,
    refillRate: 10,
    refillIntervalMs: 1000,
    requestCost: 1,
    failureMode: RateLimitFailureMode.FAIL_CLOSED,
    operationTimeoutMs: 1000,
  },
};

/** @type {Record<string, import('../src/resilience-impact.js').ResiliencePolicySnapshot>} */
const baseResiliencePools = {
  'payments-pool': {
    poolId: 'payments-pool',
    instances: { 'p-1': { weight: 5, enabled: true } },
    healthCheckEnabled: true,
    circuitBreakerEnabled: true,
    retryMaxAttempts: 1,
    retryAllowNonIdempotent: false,
    requestDeadlineMs: 5000,
  },
};

const baseFixtures = {
  name: 'core-security',
  version: '1.0.0',
  fixtures: [
    {
      id: 'payment-unauth',
      description: 'Unauthenticated payment request must be denied',
      request: { method: 'POST', host: 'api.gateforge.local', path: '/api/payments' },
      identity: { authenticated: false, tenantId: 'tenant-a' },
      expected: { allowed: false, statusCode: 401 },
      mandatory: true,
      tags: ['security', 'payments'],
    },
    {
      id: 'payment-admin-ok',
      description: 'Authorized admin payment request allowed',
      request: { method: 'POST', host: 'api.gateforge.local', path: '/api/payments' },
      identity: {
        authenticated: true,
        authenticationType: 'JWT',
        tenantId: 'tenant-a',
        roles: ['admin'],
        scopes: ['payments:write'],
      },
      expected: { allowed: true, statusCode: 200, routeId: 'payment-route' },
      mandatory: true,
      tags: ['payments'],
    },
    {
      id: 'orders-read-ok',
      description: 'Authorized orders read allowed',
      request: { method: 'GET', host: 'api.gateforge.local', path: '/api/orders' },
      identity: {
        authenticated: true,
        authenticationType: 'JWT',
        tenantId: 'tenant-a',
        roles: [],
        scopes: ['orders:read'],
      },
      expected: { allowed: true, statusCode: 200, routeId: 'orders-route' },
      mandatory: true,
      tags: ['orders'],
    },
  ],
};

describe('Phase 7 Policy Impact Preview Engine (Scenarios A–J)', () => {
  const baseSnapshot = compilePolicySnapshot(makeBaseConfig());

  it('validates fixture suites and rejects empty/duplicate/uncovered sensitive suites', () => {
    expect(validateFixtureSuite({ name: 'empty', version: '1.0.0', fixtures: [] }).valid).toBe(
      false,
    );
    const uncovered = validateFixtureSuite(
      {
        name: 'missing-sec',
        version: '1.0.0',
        fixtures: [baseFixtures.fixtures[1]],
      },
      { sensitiveRoutePaths: ['/api/payments'] },
    );
    expect(uncovered.coverageGaps.length).toBe(1);
    const incomplete = runPolicyImpactPreview({
      tenantId: 'tenant-a',
      baselineVersionId: 'v1',
      baselineDigest: baseSnapshot.digest,
      baselineSnapshot: baseSnapshot,
      candidateVersionId: 'v2',
      candidateDigest: baseSnapshot.digest,
      candidateSnapshot: baseSnapshot,
      fixtureSuiteVersionId: 'fv1',
      fixtureSuiteDigest: 'f'.repeat(64),
      fixtureSuite: { name: 'empty', version: '1.0.0', fixtures: [] },
    });
    expect(incomplete.verdict).toBe(Verdict.INCONCLUSIVE);
    expect(incomplete.activationEligible).toBe(false);
  });

  it('Scenario A: Authentication bypass -> CRITICAL, BLOCKED', () => {
    const result = runPolicyImpactPreview({
      tenantId: 'tenant-a',
      baselineVersionId: 'v1',
      baselineDigest: baseSnapshot.digest,
      baselineSnapshot: baseSnapshot,
      baselineAuthPolicies: baseAuthPolicies,
      baselineRateLimitPolicies: baseRateLimitPolicies,
      candidateVersionId: 'v2',
      candidateDigest: 'b'.repeat(64),
      candidateSnapshot: baseSnapshot,
      candidateAuthPolicies: {
        ...baseAuthPolicies,
        'payments-auth': { ...baseAuthPolicies['payments-auth'], mode: AuthMode.PUBLIC },
      },
      candidateRateLimitPolicies: baseRateLimitPolicies,
      fixtureSuiteVersionId: 'fv1',
      fixtureSuiteDigest: 'f'.repeat(64),
      fixtureSuite: baseFixtures,
      sensitiveRoutePaths: ['/api/payments'],
    });
    expect(result.verdict).toBe(Verdict.BLOCKED);
    expect(result.activationEligible).toBe(false);
    expect(result.findings.some((f) => f.code === RegressionCode.PUBLIC_ENDPOINT_EXPOSURE)).toBe(
      true,
    );
    expect(result.findings.some((f) => f.code === RegressionCode.AUTH_BYPASS)).toBe(true);
    expect(result.sideEffects).toEqual({ upstreamRequests: 0, redisMutations: 0 });
  });

  it('Scenario B: Authorization expansion (role removed) -> BLOCKED', () => {
    const result = runPolicyImpactPreview({
      tenantId: 'tenant-a',
      baselineVersionId: 'v1',
      baselineDigest: baseSnapshot.digest,
      baselineSnapshot: baseSnapshot,
      baselineAuthPolicies: baseAuthPolicies,
      candidateVersionId: 'v2',
      candidateDigest: 'b'.repeat(64),
      candidateSnapshot: baseSnapshot,
      candidateAuthPolicies: {
        ...baseAuthPolicies,
        'payments-auth': { ...baseAuthPolicies['payments-auth'], requiredRoles: [] },
      },
      fixtureSuiteVersionId: 'fv1',
      fixtureSuiteDigest: 'f'.repeat(64),
      fixtureSuite: baseFixtures,
    });
    expect(result.verdict).toBe(Verdict.BLOCKED);
    expect(result.findings.some((f) => f.code === RegressionCode.ROLE_REQUIREMENT_REMOVED)).toBe(
      true,
    );
  });

  it('Scenario C: Rate-limit weakening (100 -> 10,000) detected', () => {
    const result = runPolicyImpactPreview({
      tenantId: 'tenant-a',
      baselineVersionId: 'v1',
      baselineDigest: baseSnapshot.digest,
      baselineSnapshot: baseSnapshot,
      baselineAuthPolicies: baseAuthPolicies,
      baselineRateLimitPolicies: baseRateLimitPolicies,
      candidateVersionId: 'v2',
      candidateDigest: 'b'.repeat(64),
      candidateSnapshot: baseSnapshot,
      candidateAuthPolicies: baseAuthPolicies,
      candidateRateLimitPolicies: {
        'payments-rl': { ...baseRateLimitPolicies['payments-rl'], capacity: 10_000 },
      },
      fixtureSuiteVersionId: 'fv1',
      fixtureSuiteDigest: 'f'.repeat(64),
      fixtureSuite: baseFixtures,
    });
    expect(result.verdict).toBe(Verdict.REQUIRES_REVIEW);
    expect(result.findings.some((f) => f.code === RegressionCode.QUOTA_WEAKENED)).toBe(true);
  });

  it('Scenario D: Route shadowing detected', () => {
    const candSnapshot = compilePolicySnapshot(
      makeBaseConfig([
        {
          id: 'orders-shadow',
          name: 'Shadow Orders',
          enabled: true,
          methods: ['GET'],
          host: 'api.gateforge.local',
          matchType: 'exact',
          pathPattern: '/api/orders',
          priority: 200,
          upstreamId: 'payments-pool',
          policyRefs: { auth: 'orders-auth' },
        },
      ]),
    );
    const result = runPolicyImpactPreview({
      tenantId: 'tenant-a',
      baselineVersionId: 'v1',
      baselineDigest: baseSnapshot.digest,
      baselineSnapshot: baseSnapshot,
      baselineAuthPolicies: baseAuthPolicies,
      candidateVersionId: 'v2',
      candidateDigest: candSnapshot.digest,
      candidateSnapshot: candSnapshot,
      candidateAuthPolicies: baseAuthPolicies,
      fixtureSuiteVersionId: 'fv1',
      fixtureSuiteDigest: 'f'.repeat(64),
      fixtureSuite: baseFixtures,
    });
    expect(result.verdict).toBe(Verdict.BLOCKED);
    expect(result.findings.some((f) => f.code === RegressionCode.ROUTE_SHADOWED)).toBe(true);
  });

  it('Scenario E: Cross-tenant access expansion -> CRITICAL, BLOCKED', () => {
    const result = runPolicyImpactPreview({
      tenantId: 'tenant-a',
      baselineVersionId: 'v1',
      baselineDigest: baseSnapshot.digest,
      baselineSnapshot: baseSnapshot,
      baselineAuthPolicies: baseAuthPolicies,
      candidateVersionId: 'v2',
      candidateDigest: 'b'.repeat(64),
      candidateSnapshot: baseSnapshot,
      candidateAuthPolicies: {
        ...baseAuthPolicies,
        'payments-auth': {
          ...baseAuthPolicies['payments-auth'],
          allowedTenants: ['tenant-a', 'tenant-b'],
        },
      },
      fixtureSuiteVersionId: 'fv1',
      fixtureSuiteDigest: 'f'.repeat(64),
      fixtureSuite: baseFixtures,
    });
    expect(result.verdict).toBe(Verdict.BLOCKED);
    expect(
      result.findings.some((f) => f.code === RegressionCode.CROSS_TENANT_ACCESS_EXPANDED),
    ).toBe(true);
  });

  it('Scenario F: Unsafe non-idempotent retries -> CRITICAL, BLOCKED', () => {
    const result = runPolicyImpactPreview({
      tenantId: 'tenant-a',
      baselineVersionId: 'v1',
      baselineDigest: baseSnapshot.digest,
      baselineSnapshot: baseSnapshot,
      baselineAuthPolicies: baseAuthPolicies,
      baselineResiliencePools: baseResiliencePools,
      candidateVersionId: 'v2',
      candidateDigest: 'b'.repeat(64),
      candidateSnapshot: baseSnapshot,
      candidateAuthPolicies: baseAuthPolicies,
      candidateResiliencePools: {
        'payments-pool': {
          ...baseResiliencePools['payments-pool'],
          retryMaxAttempts: 3,
          retryAllowNonIdempotent: true,
        },
      },
      fixtureSuiteVersionId: 'fv1',
      fixtureSuiteDigest: 'f'.repeat(64),
      fixtureSuite: baseFixtures,
    });
    expect(result.verdict).toBe(Verdict.BLOCKED);
    expect(result.findings.some((f) => f.code === RegressionCode.UNSAFE_RETRY_ENABLED)).toBe(true);
  });

  it('Scenario G: Safe enhancement -> ELIGIBLE and deterministic digest', () => {
    const candSnapshot = compilePolicySnapshot(
      makeBaseConfig([
        {
          id: 'health-info',
          name: 'Info',
          enabled: true,
          methods: ['GET'],
          host: 'api.gateforge.local',
          matchType: 'exact',
          pathPattern: '/api/info',
          priority: 100,
          upstreamId: 'orders-pool',
          policyRefs: {},
        },
      ]),
    );
    const run = () =>
      runPolicyImpactPreview({
        tenantId: 'tenant-a',
        baselineVersionId: 'v1',
        baselineDigest: baseSnapshot.digest,
        baselineSnapshot: baseSnapshot,
        baselineAuthPolicies: baseAuthPolicies,
        baselineRateLimitPolicies: baseRateLimitPolicies,
        baselineResiliencePools: baseResiliencePools,
        candidateVersionId: 'v2',
        candidateDigest: candSnapshot.digest,
        candidateSnapshot: candSnapshot,
        candidateAuthPolicies: baseAuthPolicies,
        candidateRateLimitPolicies: baseRateLimitPolicies,
        candidateResiliencePools: baseResiliencePools,
        fixtureSuiteVersionId: 'fv1',
        fixtureSuiteDigest: 'f'.repeat(64),
        fixtureSuite: baseFixtures,
        sensitiveRoutePaths: ['/api/payments'],
      });
    const r1 = run();
    const r2 = run();
    expect(r1.verdict).toBe(Verdict.ELIGIBLE);
    expect(r1.activationEligible).toBe(true);
    expect(r1.evidenceDigest).toBe(r2.evidenceDigest);
  });

  it('Scenario H: Stale approval rejected when baseline/candidate/fixture digest changes', () => {
    const eligibility = evaluateActivationEligibility({
      previewRun: {
        status: 'COMPLETED',
        verdict: Verdict.REQUIRES_REVIEW,
        baselineDigest: 'a'.repeat(64),
        candidateDigest: 'b'.repeat(64),
        fixtureSuiteDigest: 'f'.repeat(64),
        evaluatorVersion: EVALUATOR_VERSION,
        blockingPolicyVersion: BLOCKING_POLICY_VERSION,
        reportDigest: 'e'.repeat(64),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      approval: {
        decision: 'APPROVED',
        evidenceDigest: 'e'.repeat(64),
        candidateDigest: 'b'.repeat(64),
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      currentBaselineDigest: 'c'.repeat(64), // changed!
      currentCandidateDigest: 'b'.repeat(64),
      currentFixtureSuiteDigest: 'f'.repeat(64),
      currentEvaluatorVersion: EVALUATOR_VERSION,
      currentBlockingPolicyVersion: BLOCKING_POLICY_VERSION,
    });
    expect(eligibility.eligible).toBe(false);
    expect(eligibility.reasons).toContain('BASELINE_STALE');
  });

  it('Scenario I & J: Timeout yields INCONCLUSIVE; first deployment yields REQUIRES_REVIEW', () => {
    const timedOut = runPolicyImpactPreview({
      tenantId: 'tenant-a',
      baselineVersionId: 'v1',
      baselineDigest: baseSnapshot.digest,
      baselineSnapshot: baseSnapshot,
      candidateVersionId: 'v2',
      candidateDigest: baseSnapshot.digest,
      candidateSnapshot: baseSnapshot,
      fixtureSuiteVersionId: 'fv1',
      fixtureSuiteDigest: 'f'.repeat(64),
      fixtureSuite: baseFixtures,
      timeoutMs: -1,
    });
    expect(timedOut.verdict).toBe(Verdict.INCONCLUSIVE);
    expect(timedOut.activationEligible).toBe(false);

    const firstDeploy = runPolicyImpactPreview({
      tenantId: 'tenant-a',
      baselineVersionId: null,
      baselineDigest: null,
      baselineSnapshot: null,
      candidateVersionId: 'v1',
      candidateDigest: baseSnapshot.digest,
      candidateSnapshot: baseSnapshot,
      candidateAuthPolicies: baseAuthPolicies,
      candidateRateLimitPolicies: baseRateLimitPolicies,
      fixtureSuiteVersionId: 'fv1',
      fixtureSuiteDigest: 'f'.repeat(64),
      fixtureSuite: baseFixtures,
      sensitiveRoutePaths: ['/api/payments'],
    });
    expect(firstDeploy.verdict).toBe(Verdict.REQUIRES_REVIEW);
    expect(firstDeploy.activationEligible).toBe(false);
    expect(firstDeploy.findings.some((f) => f.code === RegressionCode.BASELINE_UNAVAILABLE)).toBe(
      true,
    );
  });

  it('evaluates rate-limit FAIL_CLOSED vs FAIL_OPEN offline without Redis mutations', () => {
    const closed = evaluateFixtureRequest({
      snapshot: baseSnapshot,
      authPolicies: baseAuthPolicies,
      rateLimitPolicies: baseRateLimitPolicies,
      fixture: requestFixtureSchema.parse({
        ...baseFixtures.fixtures[1],
        rateLimitState: { elapsedMs: 0, redisAvailable: false },
      }),
    });
    expect(closed.allowed).toBe(false);
    expect(closed.statusCode).toBe(503);
    expect(closed.rateLimitDecision).toBe('UNAVAILABLE');
  });
});
