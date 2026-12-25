import { afterEach, describe, expect, it } from 'vitest';
import { createApiKeyService, createInMemoryApiKeyStore } from '@gateforge/authentication';
import { loadControlApiConfig } from '../src/config.js';
import { createControlApiApp } from '../src/app.js';
import { createLogger } from '@gateforge/observability';
import { AdminRole } from '../src/admin-auth.js';
import { createInMemoryPreviewStore } from '../src/modules/preview-store.js';
import { createInMemoryControlPlaneStore } from '../src/store.js';

/** @param {Array<Record<string, unknown>>} [extraRoutes] */
function makeSnapshot(extraRoutes = []) {
  return {
    version: '1.0.0',
    defaults: {
      requestTimeoutMs: 5000,
      connectTimeoutMs: 2000,
      maxBodyBytes: 1_048_576,
      allowedUpstreamOrigins: ['http://orders:4002'],
      trustProxyHeaders: false,
    },
    upstreams: [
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
        id: 'orders-get',
        name: 'Orders',
        enabled: true,
        methods: ['GET'],
        host: 'api.gateforge.local',
        matchType: 'exact',
        pathPattern: '/api/orders',
        priority: 100,
        upstreamId: 'orders-pool',
        policyRefs: { auth: 'orders-public' },
      },
      ...extraRoutes,
    ],
  };
}

describe('Phase 7 Control-Plane Preview, Fixture & Approval APIs', () => {
  /** @type {import('fastify').FastifyInstance[]} */
  const apps = [];

  afterEach(async () => {
    while (apps.length > 0) {
      await apps.pop()?.close();
    }
  });

  it('supports fixture publishing, preview execution, separation-of-duties approval, and eligibility', async () => {
    const store = createInMemoryControlPlaneStore();
    const previewStore = createInMemoryPreviewStore();
    const apiKeyService = createApiKeyService({
      hmacSecret: 'phase7-control-plane-test-hmac-secret',
      store: createInMemoryApiKeyStore(),
    });

    /** @type {Record<string, import('../src/admin-auth.js').AdminIdentity>} */
    const users = {
      super: { adminId: 'adm-super', isSuperAdmin: true, tenantRoles: {} },
      editor: {
        adminId: 'adm-editor',
        isSuperAdmin: false,
        tenantRoles: { 'tnt-placeholder': AdminRole.CONFIG_EDITOR },
      },
      reviewer: {
        adminId: 'adm-reviewer',
        isSuperAdmin: false,
        tenantRoles: { 'tnt-placeholder': AdminRole.REVIEWER },
      },
      otherTenant: {
        adminId: 'adm-other',
        isSuperAdmin: false,
        tenantRoles: { 'other-tenant': AdminRole.TENANT_ADMIN },
      },
    };

    const { app } = createControlApiApp({
      config: loadControlApiConfig({}),
      logger: createLogger({ service: 'control-api', instanceId: 'test', level: 'silent' }),
      database: {
        checkHealth: async () => ({ status: 'ok', latencyMs: 1 }),
        close: async () => {},
      },
      redis: {
        checkHealth: async () => ({ status: 'ok', latencyMs: 1 }),
        close: async () => {},
      },
      controlPlane: {
        store,
        previewStore,
        apiKeyService,
        authenticateAdmin: async (req) => {
          const who = String(req.headers['x-test-admin'] ?? '');
          return users[who] ?? null;
        },
      },
    });
    apps.push(app);

    // 1. Create tenant and assign tenant-scoped roles
    const tRes = await app.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: { 'x-test-admin': 'super' },
      payload: { name: 'Preview Corp', slug: 'preview-corp' },
    });
    expect(tRes.statusCode).toBe(201);
    const tenant = tRes.json();
    users.editor = {
      adminId: 'adm-editor',
      isSuperAdmin: false,
      tenantRoles: { [tenant.id]: AdminRole.CONFIG_EDITOR },
    };
    users.reviewer = {
      adminId: 'adm-reviewer',
      isSuperAdmin: false,
      tenantRoles: { [tenant.id]: AdminRole.REVIEWER },
    };

    // 2. Publish candidate version (no baseline -> first deployment REQUIRES_REVIEW)
    const dRes = await app.inject({
      method: 'POST',
      url: '/v1/config/drafts',
      headers: { 'x-test-admin': 'super' },
      payload: { tenantId: tenant.id, name: 'v1', payload: makeSnapshot() },
    });
    const draft = dRes.json();
    const pRes = await app.inject({
      method: 'POST',
      url: `/v1/config/drafts/${draft.id}/publish`,
      headers: { 'x-test-admin': 'super' },
      payload: { tenantId: tenant.id, expectedRevision: 1, version: '1.0.0' },
    });
    expect(pRes.statusCode).toBe(201);
    const version = pRes.json();

    // 3. Create & publish fixture suite
    const sRes = await app.inject({
      method: 'POST',
      url: '/v1/fixture-suites',
      headers: { 'x-test-admin': 'editor' },
      payload: {
        tenantId: tenant.id,
        name: 'orders-suite',
        payload: {
          name: 'orders-suite',
          version: '1.0.0',
          fixtures: [
            {
              id: 'orders-get-ok',
              description: 'GET /api/orders',
              request: { method: 'GET', host: 'api.gateforge.local', path: '/api/orders' },
              expected: { allowed: true, statusCode: 200 },
              mandatory: true,
              tags: ['orders'],
            },
          ],
        },
      },
    });
    expect(sRes.statusCode).toBe(201);
    const suite = sRes.json();

    const svRes = await app.inject({
      method: 'POST',
      url: `/v1/fixture-suites/${suite.id}/versions`,
      headers: { 'x-test-admin': 'editor' },
      payload: { tenantId: tenant.id, version: '1.0.0' },
    });
    expect(svRes.statusCode).toBe(201);
    const suiteVer = svRes.json();

    // 4. Execute preview
    const prvRes = await app.inject({
      method: 'POST',
      url: '/v1/previews',
      headers: { 'x-test-admin': 'editor' },
      payload: {
        tenantId: tenant.id,
        candidateVersionId: version.id,
        fixtureSuiteVersionId: suiteVer.id,
        candidateAuthPolicies: {
          'orders-public': {
            mode: 'PUBLIC',
            requiredRoles: [],
            requiredScopes: [],
            allowedTenants: [],
            forwardedHeaders: [],
          },
        },
      },
    });
    expect(prvRes.statusCode).toBe(201);
    const run = prvRes.json();
    expect(run.verdict).toBe('REQUIRES_REVIEW');

    // Cross-tenant read denied
    const crossRes = await app.inject({
      method: 'GET',
      url: `/v1/previews/${run.id}/report`,
      headers: { 'x-test-admin': 'otherTenant' },
    });
    expect(crossRes.statusCode).toBe(403);

    // Before approval: not eligible
    const eligBefore = await app.inject({
      method: 'GET',
      url: `/v1/config/versions/${version.id}/eligibility`,
      headers: { 'x-test-admin': 'reviewer' },
    });
    expect(eligBefore.json().eligible).toBe(false);

    // Editor cannot approve (no CONFIG_APPROVE permission)
    const editorApprove = await app.inject({
      method: 'POST',
      url: `/v1/previews/${run.id}/approve`,
      headers: { 'x-test-admin': 'editor' },
      payload: { tenantId: tenant.id, reason: 'Self try' },
    });
    expect(editorApprove.statusCode).toBe(403);

    // Independent reviewer approves
    const approveRes = await app.inject({
      method: 'POST',
      url: `/v1/previews/${run.id}/approve`,
      headers: { 'x-test-admin': 'reviewer' },
      payload: { tenantId: tenant.id, reason: 'Looks safe for initial deploy' },
    });
    expect(approveRes.statusCode).toBe(201);

    // After approval: eligible!
    const eligAfter = await app.inject({
      method: 'GET',
      url: `/v1/config/versions/${version.id}/eligibility`,
      headers: { 'x-test-admin': 'reviewer' },
    });
    expect(eligAfter.json().eligible).toBe(true);
  });
});
