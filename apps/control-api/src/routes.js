import { z } from 'zod';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  computeCanonicalDigest,
  gatewaySnapshotConfigSchema,
  identifierSchema,
  routeConfigSchema,
} from '@gateforge/contracts';
import { getCorrelationId } from '@gateforge/observability';
import { buildCompiledSnapshot } from '@gateforge/routing';
import { AdminPermission, requireAdminPermission } from './admin-auth.js';
import { buildOpenApiSpec } from './openapi.js';

const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

const createTenantSchema = z
  .object({
    name: z.string().min(1).max(128),
    slug: identifierSchema,
  })
  .strict();

const updateTenantSchema = z
  .object({
    name: z.string().min(1).max(128),
  })
  .strict();

const createDraftSchema = z
  .object({
    tenantId: z.string().min(1).max(64),
    name: z.string().min(1).max(128),
    baseVersionId: z.string().min(1).max(64).nullable().optional(),
    payload: gatewaySnapshotConfigSchema,
  })
  .strict();

const updateDraftSchema = z
  .object({
    tenantId: z.string().min(1).max(64),
    expectedRevision: z.number().int().min(1),
    name: z.string().min(1).max(128).optional(),
    payload: gatewaySnapshotConfigSchema.optional(),
  })
  .strict();

const publishDraftSchema = z
  .object({
    tenantId: z.string().min(1).max(64),
    expectedRevision: z.number().int().min(1),
    version: z.string().min(1).max(64),
  })
  .strict();

const createApiKeySchema = z
  .object({
    tenantId: z.string().min(1).max(64),
    principalId: z.string().min(1).max(128),
    roles: z.array(z.string().min(1)).default([]),
    scopes: z.array(z.string().min(1)).default([]),
    expiresAt: z.string().datetime().nullable().optional(),
  })
  .strict();

/**
 * @template {z.ZodTypeAny} T
 * @param {T} schema
 * @param {unknown} raw
 * @returns {z.infer<T>}
 */
function parseBody(schema, raw) {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new ValidationError(
      'Invalid request payload.',
      result.error.issues.map((issue) => ({
        path: issue.path.join('.') || 'body',
        message: issue.message,
      })),
    );
  }
  return result.data;
}

/**
 * Register all Phase 6 control-plane REST APIs onto a Fastify instance.
 * @param {object} options
 * @param {import('fastify').FastifyInstance} options.app
 * @param {ReturnType<typeof import('./store.js').createInMemoryControlPlaneStore>} options.store
 * @param {ReturnType<typeof import('@gateforge/authentication').createApiKeyService>} options.apiKeyService
 * @param {(request: import('fastify').FastifyRequest) => Promise<import('./admin-auth.js').AdminIdentity | null>} options.authenticateAdmin
 */
export function registerControlPlaneRoutes({ app, store, apiKeyService, authenticateAdmin }) {
  /**
   * Ensure tenant exists and is ACTIVE for non-super-admin operations.
   * @param {string} tenantId
   * @param {import('./admin-auth.js').AdminIdentity} admin
   */
  async function assertActiveTenantAccess(tenantId, admin) {
    const tenant = await store.getTenant(tenantId);
    if (!tenant) {
      throw new NotFoundError(`Tenant "${tenantId}" not found.`);
    }
    if (tenant.status === 'SUSPENDED' && !admin.isSuperAdmin) {
      throw new ForbiddenError('Tenant is suspended.');
    }
    return tenant;
  }

  // Protected OpenAPI spec
  app.get('/openapi.json', async (request) => {
    const admin = await authenticateAdmin(request);
    requireAdminPermission(admin, AdminPermission.OPENAPI_READ, null);
    return buildOpenApiSpec();
  });

  // --- Tenants ---
  app.post('/v1/tenants', async (request, reply) => {
    const admin = await authenticateAdmin(request);
    requireAdminPermission(admin, AdminPermission.TENANT_MANAGE, null);
    const body = parseBody(createTenantSchema, request.body);
    const tenant = await store.createTenant({
      name: body.name,
      slug: body.slug,
      actorId: admin?.adminId ?? 'unknown',
      correlationId: getCorrelationId(request),
    });
    return reply.code(201).send(tenant);
  });

  app.get('/v1/tenants', async (request) => {
    const admin = await authenticateAdmin(request);
    requireAdminPermission(admin, AdminPermission.TENANT_MANAGE, null);
    const page = parseBody(paginationSchema, request.query ?? {});
    return store.listTenants(page);
  });

  app.get('/v1/tenants/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const admin = await authenticateAdmin(request);
    requireAdminPermission(admin, AdminPermission.TENANT_READ, id);
    const tenant = await store.getTenant(id);
    if (!tenant) {
      throw new NotFoundError(`Tenant "${id}" not found.`);
    }
    return tenant;
  });

  app.patch('/v1/tenants/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const admin = await authenticateAdmin(request);
    requireAdminPermission(admin, AdminPermission.TENANT_MANAGE, id);
    const body = parseBody(updateTenantSchema, request.body);
    return store.updateTenant({
      id,
      name: body.name,
      actorId: admin?.adminId ?? 'unknown',
      correlationId: getCorrelationId(request),
      action: 'tenant.updated',
    });
  });

  app.post('/v1/tenants/:id/suspend', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const admin = await authenticateAdmin(request);
    requireAdminPermission(admin, AdminPermission.TENANT_MANAGE, null);
    return store.updateTenant({
      id,
      status: 'SUSPENDED',
      actorId: admin?.adminId ?? 'unknown',
      correlationId: getCorrelationId(request),
      action: 'tenant.suspended',
    });
  });

  app.post('/v1/tenants/:id/reactivate', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const admin = await authenticateAdmin(request);
    requireAdminPermission(admin, AdminPermission.TENANT_MANAGE, null);
    return store.updateTenant({
      id,
      status: 'ACTIVE',
      actorId: admin?.adminId ?? 'unknown',
      correlationId: getCorrelationId(request),
      action: 'tenant.reactivated',
    });
  });

  // --- Configuration Drafts ---
  app.post('/v1/config/drafts', async (request, reply) => {
    const body = parseBody(createDraftSchema, request.body);
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.DRAFT_WRITE,
      body.tenantId,
    );
    await assertActiveTenantAccess(body.tenantId, admin);
    const draft = await store.createDraft({
      tenantId: body.tenantId,
      name: body.name,
      baseVersionId: body.baseVersionId ?? null,
      payload: /** @type {Record<string, unknown>} */ (body.payload),
      actorId: admin.adminId,
      correlationId: getCorrelationId(request),
    });
    return reply.code(201).send(draft);
  });

  app.get('/v1/config/drafts', async (request) => {
    const query = /** @type {{ tenantId?: string }} */ (request.query ?? {});
    if (!query.tenantId) {
      throw new ValidationError('Query parameter "tenantId" is required.');
    }
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.DRAFT_READ,
      query.tenantId,
    );
    await assertActiveTenantAccess(query.tenantId, admin);
    const page = parseBody(paginationSchema, request.query ?? {});
    return store.listDrafts({ tenantId: query.tenantId, ...page });
  });

  app.get('/v1/config/drafts/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const draft = await store.getDraft(id);
    if (!draft) {
      throw new NotFoundError(`Draft "${id}" not found.`);
    }
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.DRAFT_READ,
      draft.tenantId,
    );
    await assertActiveTenantAccess(draft.tenantId, admin);
    return draft;
  });

  app.patch('/v1/config/drafts/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const body = parseBody(updateDraftSchema, request.body);
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.DRAFT_WRITE,
      body.tenantId,
    );
    await assertActiveTenantAccess(body.tenantId, admin);
    return store.updateDraft({
      id,
      tenantId: body.tenantId,
      expectedRevision: body.expectedRevision,
      name: body.name,
      payload: body.payload ? /** @type {Record<string, unknown>} */ (body.payload) : undefined,
      actorId: admin.adminId,
      correlationId: getCorrelationId(request),
    });
  });

  app.post('/v1/config/drafts/:id/validate', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const draft = await store.getDraft(id);
    if (!draft) {
      throw new NotFoundError(`Draft "${id}" not found.`);
    }
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.DRAFT_READ,
      draft.tenantId,
    );
    await assertActiveTenantAccess(draft.tenantId, admin);
    const compiled = buildCompiledSnapshot(draft.payload);
    return {
      valid: true,
      draftId: draft.id,
      revision: draft.revision,
      digest: compiled.digest,
      routeCount: compiled.routeIndex.allRoutes.length,
      upstreamCount: compiled.upstreamsById.size,
    };
  });

  app.post('/v1/config/drafts/:id/publish', async (request, reply) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const body = parseBody(publishDraftSchema, request.body);
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.CONFIG_PUBLISH,
      body.tenantId,
    );
    await assertActiveTenantAccess(body.tenantId, admin);

    const draft = await store.getDraft(id);
    if (!draft || draft.tenantId !== body.tenantId) {
      throw new NotFoundError(`Draft "${id}" not found.`);
    }
    // Validate & compile before publishing immutable version (never auto-activates)
    const compiled = buildCompiledSnapshot(draft.payload);
    const digest = computeCanonicalDigest(draft.payload);
    const published = await store.publishVersion({
      tenantId: body.tenantId,
      draftId: id,
      expectedRevision: body.expectedRevision,
      version: body.version,
      digest,
      payload: draft.payload,
      actorId: admin.adminId,
      correlationId: getCorrelationId(request),
    });
    return reply.code(201).send({
      ...published,
      routeCount: compiled.routeIndex.allRoutes.length,
    });
  });

  // --- Draft Route Subresources ---
  app.get('/v1/config/drafts/:id/routes', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const draft = await store.getDraft(id);
    if (!draft) {
      throw new NotFoundError(`Draft "${id}" not found.`);
    }
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.DRAFT_READ,
      draft.tenantId,
    );
    await assertActiveTenantAccess(draft.tenantId, admin);
    const routes = Array.isArray(draft.payload.routes) ? draft.payload.routes : [];
    return { draftId: draft.id, revision: draft.revision, items: routes };
  });

  app.post('/v1/config/drafts/:id/routes', async (request, reply) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const body = parseBody(
      z.object({ expectedRevision: z.number().int().min(1), route: routeConfigSchema }).strict(),
      request.body,
    );
    const draft = await store.getDraft(id);
    if (!draft) {
      throw new NotFoundError(`Draft "${id}" not found.`);
    }
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.DRAFT_WRITE,
      draft.tenantId,
    );
    await assertActiveTenantAccess(draft.tenantId, admin);
    const currentRoutes = Array.isArray(draft.payload.routes) ? [...draft.payload.routes] : [];
    if (currentRoutes.some((r) => r && r.id === body.route.id)) {
      throw new ConflictError(`Route "${body.route.id}" already exists in draft.`);
    }
    const nextPayload = { ...draft.payload, routes: [...currentRoutes, body.route] };
    buildCompiledSnapshot(nextPayload);
    const updated = await store.updateDraft({
      id,
      tenantId: draft.tenantId,
      expectedRevision: body.expectedRevision,
      payload: nextPayload,
      actorId: admin.adminId,
      correlationId: getCorrelationId(request),
      action: 'draft.route_added',
    });
    return reply.code(201).send(updated);
  });

  app.patch('/v1/config/drafts/:id/routes/:routeId', async (request) => {
    const { id, routeId } = /** @type {{ id: string, routeId: string }} */ (request.params);
    const body = parseBody(
      z.object({ expectedRevision: z.number().int().min(1), route: routeConfigSchema }).strict(),
      request.body,
    );
    const draft = await store.getDraft(id);
    if (!draft) {
      throw new NotFoundError(`Draft "${id}" not found.`);
    }
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.DRAFT_WRITE,
      draft.tenantId,
    );
    await assertActiveTenantAccess(draft.tenantId, admin);
    const currentRoutes = Array.isArray(draft.payload.routes) ? [...draft.payload.routes] : [];
    const idx = currentRoutes.findIndex((r) => r && r.id === routeId);
    if (idx === -1) {
      throw new NotFoundError(`Route "${routeId}" not found in draft.`);
    }
    currentRoutes[idx] = body.route;
    const nextPayload = { ...draft.payload, routes: currentRoutes };
    buildCompiledSnapshot(nextPayload);
    return store.updateDraft({
      id,
      tenantId: draft.tenantId,
      expectedRevision: body.expectedRevision,
      payload: nextPayload,
      actorId: admin.adminId,
      correlationId: getCorrelationId(request),
      action: 'draft.route_updated',
    });
  });

  app.delete('/v1/config/drafts/:id/routes/:routeId', async (request) => {
    const { id, routeId } = /** @type {{ id: string, routeId: string }} */ (request.params);
    const query = parseBody(
      z.object({ expectedRevision: z.coerce.number().int().min(1) }),
      request.query ?? {},
    );
    const draft = await store.getDraft(id);
    if (!draft) {
      throw new NotFoundError(`Draft "${id}" not found.`);
    }
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.DRAFT_WRITE,
      draft.tenantId,
    );
    await assertActiveTenantAccess(draft.tenantId, admin);
    const currentRoutes = Array.isArray(draft.payload.routes) ? draft.payload.routes : [];
    const nextRoutes = currentRoutes.filter((r) => !r || r.id !== routeId);
    if (nextRoutes.length === currentRoutes.length) {
      throw new NotFoundError(`Route "${routeId}" not found in draft.`);
    }
    return store.updateDraft({
      id,
      tenantId: draft.tenantId,
      expectedRevision: query.expectedRevision,
      payload: { ...draft.payload, routes: nextRoutes },
      actorId: admin.adminId,
      correlationId: getCorrelationId(request),
      action: 'draft.route_deleted',
    });
  });

  // --- Published Versions (Immutable) ---
  app.get('/v1/config/versions', async (request) => {
    const query = /** @type {{ tenantId?: string }} */ (request.query ?? {});
    if (!query.tenantId) {
      throw new ValidationError('Query parameter "tenantId" is required.');
    }
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.CONFIG_READ,
      query.tenantId,
    );
    await assertActiveTenantAccess(query.tenantId, admin);
    const page = parseBody(paginationSchema, request.query ?? {});
    return store.listVersions({ tenantId: query.tenantId, ...page });
  });

  app.get('/v1/config/versions/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const version = await store.getVersion(id);
    if (!version) {
      throw new NotFoundError(`Configuration version "${id}" not found.`);
    }
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.CONFIG_READ,
      version.tenantId,
    );
    await assertActiveTenantAccess(version.tenantId, admin);
    return version;
  });

  // --- API Keys ---
  app.post('/v1/api-keys', async (request, reply) => {
    const body = parseBody(createApiKeySchema, request.body);
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.API_KEY_MANAGE,
      body.tenantId,
    );
    await assertActiveTenantAccess(body.tenantId, admin);
    const created = await apiKeyService.createKey({
      tenantId: body.tenantId,
      principalId: body.principalId,
      roles: body.roles,
      scopes: body.scopes,
      expiresAt: body.expiresAt ?? null,
      actor: admin.adminId,
    });
    await store.recordAudit({
      tenantId: body.tenantId,
      actorId: admin.adminId,
      action: 'api_key.created',
      resourceType: 'api_key',
      resourceId: created.metadata.keyId,
      correlationId: getCorrelationId(request),
      outcome: 'SUCCESS',
      metadata: { keyPrefix: created.metadata.keyPrefix, principalId: body.principalId },
    });
    return reply.code(201).send(created);
  });

  app.get('/v1/api-keys', async (request) => {
    const query = /** @type {{ tenantId?: string }} */ (request.query ?? {});
    if (!query.tenantId) {
      throw new ValidationError('Query parameter "tenantId" is required.');
    }
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.API_KEY_READ,
      query.tenantId,
    );
    await assertActiveTenantAccess(query.tenantId, admin);
    const items = await apiKeyService.listKeys(query.tenantId);
    return { items, total: items.length };
  });

  app.get('/v1/api-keys/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const query = /** @type {{ tenantId?: string }} */ (request.query ?? {});
    if (!query.tenantId) {
      throw new ValidationError('Query parameter "tenantId" is required.');
    }
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.API_KEY_READ,
      query.tenantId,
    );
    await assertActiveTenantAccess(query.tenantId, admin);
    const items = await apiKeyService.listKeys(query.tenantId);
    const found = items.find((item) => item.keyId === id);
    if (!found) {
      throw new NotFoundError(`API key "${id}" not found.`);
    }
    return found;
  });

  app.post('/v1/api-keys/:id/revoke', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const body = parseBody(
      z.object({ tenantId: z.string().min(1).max(64) }).strict(),
      request.body,
    );
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.API_KEY_MANAGE,
      body.tenantId,
    );
    await assertActiveTenantAccess(body.tenantId, admin);
    const revoked = await apiKeyService.revokeKey(id, admin.adminId);
    await store.recordAudit({
      tenantId: body.tenantId,
      actorId: admin.adminId,
      action: 'api_key.revoked',
      resourceType: 'api_key',
      resourceId: id,
      correlationId: getCorrelationId(request),
      outcome: 'SUCCESS',
      metadata: { revokedAt: revoked.revokedAt },
    });
    return revoked;
  });

  app.post('/v1/api-keys/:id/rotate', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const body = parseBody(
      z.object({ tenantId: z.string().min(1).max(64) }).strict(),
      request.body,
    );
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.API_KEY_MANAGE,
      body.tenantId,
    );
    await assertActiveTenantAccess(body.tenantId, admin);
    const rotated = await apiKeyService.rotateKey(id, { actor: admin.adminId });
    await store.recordAudit({
      tenantId: body.tenantId,
      actorId: admin.adminId,
      action: 'api_key.rotated',
      resourceType: 'api_key',
      resourceId: id,
      correlationId: getCorrelationId(request),
      outcome: 'SUCCESS',
      metadata: { rotatedToKeyId: rotated.metadata.keyId },
    });
    return rotated;
  });

  // --- Audit History (Read-Only) ---
  app.get('/v1/audit-events', async (request) => {
    const query = /** @type {{ tenantId?: string }} */ (request.query ?? {});
    const tenantId = query.tenantId ?? null;
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.AUDIT_READ,
      tenantId,
    );
    if (tenantId) {
      await assertActiveTenantAccess(tenantId, admin);
    }
    const page = parseBody(paginationSchema, request.query ?? {});
    return store.listAuditEvents({ tenantId, ...page });
  });

  app.get('/v1/audit-events/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const evt = await store.getAuditEvent(id);
    if (!evt) {
      throw new NotFoundError(`Audit event "${id}" not found.`);
    }
    requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.AUDIT_READ,
      evt.tenantId,
    );
    return evt;
  });
}
