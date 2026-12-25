import { describe, expect, it } from 'vitest';
import { AuthMode, createAuthContext } from '@gateforge/authentication';
import { compareAuthorizationImpact, compilePolicySnapshot } from '../src/index.js';

function makeSnapshot() {
  return compilePolicySnapshot({
    version: '1.0.0',
    upstreams: [{ id: 'orders', baseUrl: 'http://orders.internal:4002', enabled: true }],
    routes: [
      {
        id: 'orders-get',
        name: 'Get order',
        enabled: true,
        methods: ['GET'],
        host: '*',
        matchType: 'param',
        pathPattern: '/orders/:id',
        priority: 100,
        upstreamId: 'orders',
        policyRefs: { auth: 'orders-auth' },
      },
    ],
  });
}

const viewerCtx = createAuthContext({
  authenticationType: 'JWT',
  principalId: 'viewer-1',
  userId: 'viewer-1',
  tenantId: 'tenant-a',
  credentialId: null,
  roles: ['viewer'],
  scopes: ['orders:read'],
  authenticatedAt: '2026-12-25T10:00:00.000Z',
  expiresAt: '2026-12-25T11:00:00.000Z',
});

const otherTenantCtx = createAuthContext({
  authenticationType: 'JWT',
  principalId: 'support-b',
  userId: 'support-b',
  tenantId: 'tenant-b',
  credentialId: null,
  roles: ['support'],
  scopes: ['orders:read'],
  authenticatedAt: '2026-12-25T10:00:00.000Z',
  expiresAt: '2026-12-25T11:00:00.000Z',
});

/** @type {Record<string, import('@gateforge/authentication').RouteAuthPolicy>} */
const basePolicies = {
  'orders-auth': {
    mode: AuthMode.JWT,
    requiredRoles: ['admin', 'support'],
    requiredScopes: ['orders:read'],
    allowedTenants: ['tenant-a'],
    forwardedHeaders: ['x-gateforge-tenant-id'],
  },
};

const fixtures = [
  {
    name: 'viewer-denied',
    request: { host: 'api.local', method: 'GET', path: '/orders/42', authContext: viewerCtx },
    expected: { decision: /** @type {'DENY'} */ ('DENY'), statusCode: 403 },
  },
  {
    name: 'cross-tenant-denied',
    request: { host: 'api.local', method: 'GET', path: '/orders/42', authContext: otherTenantCtx },
    expected: { decision: /** @type {'DENY'} */ ('DENY'), statusCode: 403 },
  },
];

describe('@gateforge/policy-core authorization impact preview', () => {
  it('detects protected -> PUBLIC regression', () => {
    const snapshot = makeSnapshot();
    const result = compareAuthorizationImpact({
      baseSnapshot: snapshot,
      baseAuthPolicies: basePolicies,
      candidateSnapshot: snapshot,
      candidateAuthPolicies: {
        'orders-auth': { ...basePolicies['orders-auth'], mode: AuthMode.PUBLIC },
      },
      fixtures,
    });
    expect(result.activationEligible).toBe(false);
    expect(result.regressions.some((r) => r.type === 'PROTECTED_BECAME_PUBLIC')).toBe(true);
    expect(result.regressions.some((r) => r.type === 'AUTH_BYPASS')).toBe(true);
  });

  it('detects required role removal, scope removal, cross-tenant expansion, and auth mode weakening', () => {
    const snapshot = makeSnapshot();

    const roleRemoved = compareAuthorizationImpact({
      baseSnapshot: snapshot,
      baseAuthPolicies: basePolicies,
      candidateSnapshot: snapshot,
      candidateAuthPolicies: {
        'orders-auth': { ...basePolicies['orders-auth'], requiredRoles: ['support'] },
      },
      fixtures,
    });
    expect(roleRemoved.regressions.some((r) => r.type === 'REQUIRED_ROLE_REMOVED')).toBe(true);

    const scopeRemoved = compareAuthorizationImpact({
      baseSnapshot: snapshot,
      baseAuthPolicies: basePolicies,
      candidateSnapshot: snapshot,
      candidateAuthPolicies: {
        'orders-auth': { ...basePolicies['orders-auth'], requiredScopes: [] },
      },
      fixtures,
    });
    expect(scopeRemoved.regressions.some((r) => r.type === 'REQUIRED_SCOPE_REMOVED')).toBe(true);

    const tenantExpanded = compareAuthorizationImpact({
      baseSnapshot: snapshot,
      baseAuthPolicies: basePolicies,
      candidateSnapshot: snapshot,
      candidateAuthPolicies: {
        'orders-auth': { ...basePolicies['orders-auth'], allowedTenants: [] },
      },
      fixtures,
    });
    expect(tenantExpanded.regressions.some((r) => r.type === 'TENANT_ISOLATION_REMOVED')).toBe(
      true,
    );

    const modeWeakened = compareAuthorizationImpact({
      baseSnapshot: snapshot,
      baseAuthPolicies: basePolicies,
      candidateSnapshot: snapshot,
      candidateAuthPolicies: {
        'orders-auth': { ...basePolicies['orders-auth'], mode: AuthMode.JWT_OR_API_KEY },
      },
      fixtures,
    });
    expect(modeWeakened.regressions.some((r) => r.type === 'AUTH_MODE_WEAKENED')).toBe(true);
  });

  it('allows identical compliant candidate policy', () => {
    const snapshot = makeSnapshot();
    const result = compareAuthorizationImpact({
      baseSnapshot: snapshot,
      baseAuthPolicies: basePolicies,
      candidateSnapshot: snapshot,
      candidateAuthPolicies: basePolicies,
      fixtures,
    });
    expect(result.activationEligible).toBe(true);
    expect(result.regressions).toHaveLength(0);
  });
});
