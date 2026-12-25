import { AuthMode } from '@gateforge/authentication';
import { RateLimitFailureMode, RateLimitScope } from '@gateforge/rate-limiter';
import { compilePolicySnapshot, runPolicyImpactPreview } from '@gateforge/policy-core';

const baseConfig = {
  version: '1.0.0',
  defaults: {
    requestTimeoutMs: 5000,
    connectTimeoutMs: 2000,
    maxBodyBytes: 1_048_576,
    allowedUpstreamOrigins: ['http://payment-mock-service:4003'],
    trustProxyHeaders: false,
  },
  upstreams: [
    {
      id: 'payments-pool',
      baseUrl: 'http://payment-mock-service:4003',
      enabled: true,
      timeoutMs: 5000,
      connectTimeoutMs: 2000,
      maxConnections: 16,
      keepAliveTimeoutMs: 30000,
    },
  ],
  routes: [
    {
      id: 'payments-simulate',
      name: 'Synthetic Payment',
      enabled: true,
      methods: ['POST'],
      host: 'api.gateforge.local',
      matchType: 'exact',
      pathPattern: '/payments/simulate',
      priority: 100,
      upstreamId: 'payments-pool',
      policyRefs: { auth: 'payments-auth', rateLimit: 'payments-rl' },
    },
  ],
};

const baseAuth = {
  'payments-auth': {
    mode: AuthMode.JWT,
    requiredRoles: ['admin'],
    requiredScopes: ['payments:write'],
    allowedTenants: ['tenant-demo'],
    forwardedHeaders: ['x-gateforge-tenant-id', 'x-gateforge-principal', 'x-gateforge-auth-type'],
  },
};

const baseRl = {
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

const fixtures = {
  name: 'demo-payments-security',
  version: '1.0.0',
  fixtures: [
    {
      id: 'payment-unauth',
      description: 'Unauthenticated payment request must be denied',
      request: { method: 'POST', host: 'api.gateforge.local', path: '/payments/simulate' },
      identity: { authenticated: false, tenantId: 'tenant-demo' },
      expected: { allowed: false, statusCode: 401 },
      mandatory: true,
      tags: ['security', 'payments'],
    },
    {
      id: 'payment-admin-ok',
      description: 'Authorized admin payment request allowed',
      request: { method: 'POST', host: 'api.gateforge.local', path: '/payments/simulate' },
      identity: {
        authenticated: true,
        authenticationType: 'JWT',
        tenantId: 'tenant-demo',
        roles: ['admin'],
        scopes: ['payments:write'],
      },
      expected: { allowed: true, statusCode: 200 },
      mandatory: true,
      tags: ['payments'],
    },
  ],
};

const baseSnap = compilePolicySnapshot(baseConfig);

console.log('=== GateForge Flagship Policy Impact Preview Demo ===');

const unsafeResult = runPolicyImpactPreview({
  tenantId: 'tenant-demo',
  baselineVersionId: 'ver-1.0.0',
  baselineDigest: baseSnap.digest,
  baselineSnapshot: baseSnap,
  baselineAuthPolicies: baseAuth,
  baselineRateLimitPolicies: baseRl,
  candidateVersionId: 'ver-1.1.0-unsafe',
  candidateDigest: 'u'.repeat(64),
  candidateSnapshot: baseSnap,
  candidateAuthPolicies: {
    'payments-auth': { ...baseAuth['payments-auth'], mode: AuthMode.PUBLIC },
  },
  candidateRateLimitPolicies: baseRl,
  fixtureSuiteVersionId: 'fver-1.0.0',
  fixtureSuiteDigest: 'f'.repeat(64),
  fixtureSuite: fixtures,
  sensitiveRoutePaths: ['/payments/simulate'],
});

console.log('\n[1] Unsafe Candidate (JWT removed from /payments/simulate):');
console.log(
  JSON.stringify(
    {
      verdict: unsafeResult.verdict,
      activationEligible: unsafeResult.activationEligible,
      blockingFindings: unsafeResult.findings.filter((f) => f.blocking).map((f) => f.code),
      sideEffects: unsafeResult.sideEffects,
      evidenceDigest: unsafeResult.evidenceDigest,
    },
    null,
    2,
  ),
);

const safeSnap = compilePolicySnapshot({
  ...baseConfig,
  version: '1.1.0-safe',
  routes: [
    ...baseConfig.routes,
    {
      id: 'status-public',
      name: 'Status',
      enabled: true,
      methods: ['GET'],
      host: 'api.gateforge.local',
      matchType: 'exact',
      pathPattern: '/status',
      priority: 100,
      upstreamId: 'payments-pool',
      policyRefs: {},
    },
  ],
});

const safeResult = runPolicyImpactPreview({
  tenantId: 'tenant-demo',
  baselineVersionId: 'ver-1.0.0',
  baselineDigest: baseSnap.digest,
  baselineSnapshot: baseSnap,
  baselineAuthPolicies: baseAuth,
  baselineRateLimitPolicies: baseRl,
  candidateVersionId: 'ver-1.1.0-safe',
  candidateDigest: safeSnap.digest,
  candidateSnapshot: safeSnap,
  candidateAuthPolicies: baseAuth,
  candidateRateLimitPolicies: baseRl,
  fixtureSuiteVersionId: 'fver-1.0.0',
  fixtureSuiteDigest: 'f'.repeat(64),
  fixtureSuite: fixtures,
  sensitiveRoutePaths: ['/payments/simulate'],
});

console.log('\n[2] Safe Candidate (Adds /status without weakening /payments/simulate):');
console.log(
  JSON.stringify(
    {
      verdict: safeResult.verdict,
      activationEligible: safeResult.activationEligible,
      blockingFindings: safeResult.findings.filter((f) => f.blocking).map((f) => f.code),
      sideEffects: safeResult.sideEffects,
      evidenceDigest: safeResult.evidenceDigest,
    },
    null,
    2,
  ),
);
