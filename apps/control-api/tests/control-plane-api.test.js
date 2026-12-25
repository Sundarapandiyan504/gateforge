import { Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createApiKeyService, createInMemoryApiKeyStore } from '@gateforge/authentication';
import { ServiceStatus } from '@gateforge/contracts';
import { createLogger } from '@gateforge/observability';
import { AdminRole } from '../src/admin-auth.js';
import { createControlApiApp } from '../src/app.js';
import { loadControlApiConfig } from '../src/config.js';
import { createInMemoryControlPlaneStore } from '../src/store.js';

function createSilentLogger() {
  return createLogger({
    service: 'control-api',
    instanceId: 'ctrl-api-test',
    level: 'silent',
    destination: new Writable({
      write(_c, _e, cb) {
        cb();
      },
    }),
  });
}

function makeSampleSnapshotConfig() {
  return {
    version: '1.0.0',
    upstreams: [{ id: 'orders', baseUrl: 'http://order-service:4002', enabled: true }],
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
      },
    ],
  };
}

describe('@gateforge/control-api Phase 6 REST APIs', () => {
  it('enforces RBAC, tenant isolation, suspension, optimistic concurrency, immutable publish, API keys, audit, and OpenAPI', async () => {
    const store = createInMemoryControlPlaneStore();
    const apiKeyService = createApiKeyService({
      hmacSecret: 'control-plane-test-hmac-secret-32b',
      store: createInMemoryApiKeyStore(),
    });

    /** @type {Record<string, import('../src/admin-auth.js').AdminIdentity>} */
    const tokens = {
      super: { adminId: 'adm-super', isSuperAdmin: true, tenantRoles: {} },
      tAdmin: { adminId: 'adm-t1', isSuperAdmin: false, tenantRoles: {} },
      editor: { adminId: 'adm-ed1', isSuperAdmin: false, tenantRoles: {} },
      viewer: { adminId: 'adm-vw1', isSuperAdmin: false, tenantRoles: {} },
      otherTenant: {
        adminId: 'adm-other',
        isSuperAdmin: false,
        tenantRoles: { 'tnt-other': AdminRole.TENANT_ADMIN },
      },
    };

    const { app, shutdown } = createControlApiApp({
      config: loadControlApiConfig({}),
      logger: createSilentLogger(),
      database: {
        checkHealth: vi.fn(async () => ({ status: ServiceStatus.OK, latencyMs: 1 })),
        close: vi.fn(async () => undefined),
      },
      redis: {
        checkHealth: vi.fn(async () => ({ status: ServiceStatus.OK, latencyMs: 1 })),
        close: vi.fn(async () => undefined),
      },
      controlPlane: {
        store,
        apiKeyService,
        authenticateAdmin: async (req) => {
          const auth = req.headers.authorization;
          if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) {
            return null;
          }
          return tokens[auth.slice(7)] ?? null;
        },
      },
    });

    // Unauthenticated OpenAPI rejected
    expect((await app.inject({ method: 'GET', url: '/openapi.json' })).statusCode).toBe(401);
    const openApi = await app.inject({
      method: 'GET',
      url: '/openapi.json',
      headers: { authorization: 'Bearer super' },
    });
    expect(openApi.statusCode).toBe(200);
    expect(openApi.json().openapi).toBe('3.1.0');

    // Create tenant (SUPER_ADMIN only)
    const deniedTenant = await app.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: { authorization: 'Bearer otherTenant' },
      payload: { name: 'Demo', slug: 'demo' },
    });
    expect(deniedTenant.statusCode).toBe(403);

    const createdTenant = await app.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: { authorization: 'Bearer super' },
      payload: { name: 'Demo Workspace', slug: 'demo' },
    });
    expect(createdTenant.statusCode).toBe(201);
    const tenantId = createdTenant.json().id;

    // Duplicate slug rejected (409)
    const dupTenant = await app.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: { authorization: 'Bearer super' },
      payload: { name: 'Demo 2', slug: 'demo' },
    });
    expect(dupTenant.statusCode).toBe(409);

    // Assign tenant-scoped roles
    tokens.tAdmin = {
      adminId: 'adm-t1',
      isSuperAdmin: false,
      tenantRoles: { [tenantId]: AdminRole.TENANT_ADMIN },
    };
    tokens.editor = {
      adminId: 'adm-ed1',
      isSuperAdmin: false,
      tenantRoles: { [tenantId]: AdminRole.CONFIG_EDITOR },
    };
    tokens.viewer = {
      adminId: 'adm-vw1',
      isSuperAdmin: false,
      tenantRoles: { [tenantId]: AdminRole.VIEWER },
    };

    // Cross-tenant read blocked
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/tenants/${tenantId}`,
          headers: { authorization: 'Bearer otherTenant' },
        })
      ).statusCode,
    ).toBe(403);

    // Create draft (editor allowed, viewer denied)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/config/drafts',
          headers: { authorization: 'Bearer viewer' },
          payload: { tenantId, name: 'v1 draft', payload: makeSampleSnapshotConfig() },
        })
      ).statusCode,
    ).toBe(403);

    const draftRes = await app.inject({
      method: 'POST',
      url: '/v1/config/drafts',
      headers: { authorization: 'Bearer editor' },
      payload: { tenantId, name: 'v1 draft', payload: makeSampleSnapshotConfig() },
    });
    expect(draftRes.statusCode).toBe(201);
    const draftId = draftRes.json().id;
    expect(draftRes.json().revision).toBe(1);

    // Add route to draft -> revision 2
    const addRouteRes = await app.inject({
      method: 'POST',
      url: `/v1/config/drafts/${draftId}/routes`,
      headers: { authorization: 'Bearer editor' },
      payload: {
        expectedRevision: 1,
        route: {
          id: 'orders-list',
          name: 'List orders',
          enabled: true,
          methods: ['GET'],
          host: '*',
          matchType: 'exact',
          pathPattern: '/orders',
          priority: 100,
          upstreamId: 'orders',
        },
      },
    });
    expect(addRouteRes.statusCode).toBe(201);
    expect(addRouteRes.json().revision).toBe(2);

    // Stale optimistic concurrency revision returns 409
    const conflictRes = await app.inject({
      method: 'PATCH',
      url: `/v1/config/drafts/${draftId}`,
      headers: { authorization: 'Bearer editor' },
      payload: { tenantId, expectedRevision: 1, name: 'stale edit' },
    });
    expect(conflictRes.statusCode).toBe(409);

    // Validate draft
    const valRes = await app.inject({
      method: 'POST',
      url: `/v1/config/drafts/${draftId}/validate`,
      headers: { authorization: 'Bearer viewer' },
    });
    expect(valRes.statusCode).toBe(200);
    expect(valRes.json().valid).toBe(true);
    expect(valRes.json().routeCount).toBe(2);

    // Editor cannot publish immutable version; TENANT_ADMIN can
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/config/drafts/${draftId}/publish`,
          headers: { authorization: 'Bearer editor' },
          payload: { tenantId, expectedRevision: 2, version: '1.0.0' },
        })
      ).statusCode,
    ).toBe(403);

    const pubRes = await app.inject({
      method: 'POST',
      url: `/v1/config/drafts/${draftId}/publish`,
      headers: { authorization: 'Bearer tAdmin' },
      payload: { tenantId, expectedRevision: 2, version: '1.0.0' },
    });
    expect(pubRes.statusCode).toBe(201);
    expect(pubRes.json().state).toBe('PUBLISHED');
    expect(pubRes.json().digest).toHaveLength(64);

    // Duplicate published version rejected
    const dupPub = await app.inject({
      method: 'POST',
      url: `/v1/config/drafts/${draftId}/publish`,
      headers: { authorization: 'Bearer tAdmin' },
      payload: { tenantId, expectedRevision: 2, version: '1.0.0' },
    });
    expect(dupPub.statusCode).toBe(409);

    // API key create -> list/get never expose rawKey or keyHashHex -> rotate -> revoke
    const keyRes = await app.inject({
      method: 'POST',
      url: '/v1/api-keys',
      headers: { authorization: 'Bearer tAdmin' },
      payload: { tenantId, principalId: 'svc-1', scopes: ['orders:read'] },
    });
    expect(keyRes.statusCode).toBe(201);
    const { rawKey, metadata } = keyRes.json();
    expect(rawKey).toMatch(/^gf_/);

    const listKeys = await app.inject({
      method: 'GET',
      url: `/v1/api-keys?tenantId=${tenantId}`,
      headers: { authorization: 'Bearer viewer' },
    });
    expect(listKeys.statusCode).toBe(403); // viewer cannot read api keys

    const listKeysOk = await app.inject({
      method: 'GET',
      url: `/v1/api-keys?tenantId=${tenantId}`,
      headers: { authorization: 'Bearer tAdmin' },
    });
    expect(listKeysOk.statusCode).toBe(200);
    expect(JSON.stringify(listKeysOk.json())).not.toContain(rawKey);
    expect(JSON.stringify(listKeysOk.json())).not.toContain('keyHashHex');

    const rotateRes = await app.inject({
      method: 'POST',
      url: `/v1/api-keys/${metadata.keyId}/rotate`,
      headers: { authorization: 'Bearer tAdmin' },
      payload: { tenantId },
    });
    expect(rotateRes.statusCode).toBe(200);
    expect(rotateRes.json().rawKey).not.toBe(rawKey);

    const revokeRes = await app.inject({
      method: 'POST',
      url: `/v1/api-keys/${rotateRes.json().metadata.keyId}/revoke`,
      headers: { authorization: 'Bearer tAdmin' },
      payload: { tenantId },
    });
    expect(revokeRes.statusCode).toBe(200);
    expect(revokeRes.json().revokedAt).toBeTruthy();

    // Audit history contains events with ZERO raw API key secrets
    const auditRes = await app.inject({
      method: 'GET',
      url: `/v1/audit-events?tenantId=${tenantId}&limit=50`,
      headers: { authorization: 'Bearer tAdmin' },
    });
    expect(auditRes.statusCode).toBe(200);
    expect(auditRes.json().total).toBeGreaterThanOrEqual(6);
    expect(JSON.stringify(auditRes.json())).not.toContain(rawKey);

    // Suspend tenant blocks tenant-admin access
    const suspendRes = await app.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/suspend`,
      headers: { authorization: 'Bearer super' },
    });
    expect(suspendRes.statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/config/drafts?tenantId=${tenantId}`,
          headers: { authorization: 'Bearer tAdmin' },
        })
      ).statusCode,
    ).toBe(403);

    await shutdown();
  });
});
