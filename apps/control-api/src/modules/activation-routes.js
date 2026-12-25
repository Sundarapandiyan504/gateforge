import {
  extractBearerToken,
  verifyInternalServiceJwt,
  verifyReplicaEd25519Jwt,
} from '@gateforge/authentication';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { NotFoundError, UnauthorizedError, ValidationError } from '@gateforge/contracts';
import { getCorrelationId } from '@gateforge/observability';
import { AdminPermission, requireAdminPermission } from '../admin-auth.js';

const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

const activateSchema = z
  .object({
    tenantId: z.string().min(1).max(64),
    targetVersionId: z.string().min(1).max(64),
    expectedEpoch: z.number().int().min(0),
    previewRunId: z.string().min(1).max(64),
    idempotencyKey: z.string().min(1).max(128).optional(),
    reason: z.string().min(1).max(512).default('Approved configuration activation'),
  })
  .strict();

const rollbackSchema = z
  .object({
    tenantId: z.string().min(1).max(64),
    targetVersionId: z.string().min(1).max(64),
    expectedEpoch: z.number().int().min(1),
    previewRunId: z.string().min(1).max(64),
    idempotencyKey: z.string().min(1).max(128).optional(),
    reason: z.string().min(1).max(512),
  })
  .strict();

const registerReplicaSchema = z
  .object({
    replicaId: z.string().min(1).max(128),
    instanceSessionId: z.string().min(1).max(128),
    deploymentGroup: z.string().min(1).max(64).default('default'),
    gatewayVersion: z.string().min(1).max(32).default('0.1.0'),
    readinessStatus: z.string().min(1).max(24).default('READY'),
  })
  .strict();

const heartbeatSchema = z
  .object({
    replicaId: z.string().min(1).max(128),
    instanceSessionId: z.string().min(1).max(128),
    readinessStatus: z.string().min(1).max(24).default('READY'),
  })
  .strict();

const ackSchema = z
  .object({
    activationId: z.string().min(1).max(64),
    replicaId: z.string().min(1).max(128),
    instanceSessionId: z.string().min(1).max(128),
    epoch: z.number().int().min(0),
    digest: z.string().min(1).max(64),
    status: z.enum(['APPLIED', 'FAILED', 'STALE']),
    errorCode: z.string().max(64).nullable().optional(),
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
      result.error.issues.map((i) => ({
        path: i.path.join('.') || 'body',
        message: i.message,
      })),
    );
  }
  return result.data;
}

/**
 * Enforce scoped internal service authentication (GF-SEC-005).
 * Uses per-replica Ed25519 (`EdDSA`) public-key verification when configured.
 * Disables shared HS256 JWTs and shared `x-gateforge-internal-token` in production.
 * @param {import('fastify').FastifyRequest} request
 * @param {string} expectedSecret
 * @param {Readonly<Record<string, CryptoKey | import('jose').KeyObject>> | undefined} replicaPublicKeys
 * @param {string} [expectedReplicaId]
 */
async function assertInternalAuth(request, expectedSecret, replicaPublicKeys, expectedReplicaId) {
  const hasEd25519Keys = Boolean(replicaPublicKeys && Object.keys(replicaPublicKeys).length > 0);
  const bearer = extractBearerToken(request.headers.authorization);

  if (bearer) {
    if (hasEd25519Keys && replicaPublicKeys) {
      await verifyReplicaEd25519Jwt({
        token: bearer,
        publicKeysByReplicaId: replicaPublicKeys,
        expectedReplicaId,
      });
      return;
    }
    if (process.env.NODE_ENV === 'production') {
      throw new UnauthorizedError(
        'Per-replica Ed25519 service JWT authentication required in production (shared HS256 disabled).',
      );
    }
    await verifyInternalServiceJwt({
      secret: expectedSecret,
      token: bearer,
      expectedReplicaId,
    });
    return;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new UnauthorizedError(
      'Per-replica Ed25519 service JWT required in production (shared token disabled).',
    );
  }
  if (!expectedSecret || expectedSecret.length < 16) {
    throw new UnauthorizedError('Internal service authentication is not configured.');
  }
  const provided = String(request.headers['x-gateforge-internal-token'] ?? '');
  const a = Buffer.from(provided);
  const b = Buffer.from(expectedSecret);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new UnauthorizedError('Invalid internal service token.');
  }
}

/**
 * Register Phase 8 public activation/rollback APIs and authenticated internal gateway APIs.
 * @param {object} options
 * @param {import('fastify').FastifyInstance} options.app
 * @param {ReturnType<typeof import('../store.js').createInMemoryControlPlaneStore> | ReturnType<typeof import('../postgres-store.js').createPostgresControlPlaneStore>} options.store
 * @param {ReturnType<typeof import('./activation-store.js').createPostgresActivationStore>} options.activationStore
 * @param {(request: import('fastify').FastifyRequest) => Promise<import('../admin-auth.js').AdminIdentity | null>} options.authenticateAdmin
 * @param {string} options.internalServiceToken
 * @param {Readonly<Record<string, CryptoKey | import('jose').KeyObject>>} [options.replicaPublicKeys]
 */
export function registerActivationRoutes({
  app,
  store,
  activationStore,
  authenticateAdmin,
  internalServiceToken,
  replicaPublicKeys,
}) {
  // --- Public Admin Activation APIs ---
  app.post('/v1/activations', async (request, reply) => {
    const body = parseBody(activateSchema, request.body);
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.ACTIVATION_MANAGE,
      body.tenantId,
    );
    const result = await activationStore.activateVersion({
      tenantId: body.tenantId,
      targetVersionId: body.targetVersionId,
      expectedEpoch: body.expectedEpoch,
      previewRunId: body.previewRunId,
      operationType: 'ACTIVATE',
      idempotencyKey: body.idempotencyKey ?? null,
      requestedBy: admin.adminId,
      reason: body.reason,
      correlationId: getCorrelationId(request),
    });
    return reply.code(result.idempotentReplay ? 200 : 202).send(result);
  });

  app.get('/v1/activations', async (request) => {
    const query = /** @type {{ tenantId?: string }} */ (request.query ?? {});
    if (!query.tenantId) {
      throw new ValidationError('Query parameter "tenantId" is required.');
    }
    requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.ACTIVATION_READ,
      query.tenantId,
    );
    const page = parseBody(paginationSchema, request.query ?? {});
    return activationStore.listActivations({ tenantId: query.tenantId, ...page });
  });

  app.get('/v1/activations/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const activation = await activationStore.getActivation(id);
    if (!activation) {
      throw new NotFoundError(`Activation "${id}" not found.`);
    }
    requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.ACTIVATION_READ,
      activation.tenantId,
    );
    return activation;
  });

  app.get('/v1/activations/:id/replicas', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const activation = await activationStore.getActivation(id);
    if (!activation) {
      throw new NotFoundError(`Activation "${id}" not found.`);
    }
    requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.ACTIVATION_READ,
      activation.tenantId,
    );
    const items = await activationStore.listReplicaAcks(id);
    return { activationId: id, items, total: items.length };
  });

  app.post('/v1/activations/:id/rollback', async (request, reply) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const body = parseBody(rollbackSchema, request.body);
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.ACTIVATION_MANAGE,
      body.tenantId,
    );
    const original = await activationStore.getActivation(id);
    if (!original || original.tenantId !== body.tenantId) {
      throw new NotFoundError(`Activation "${id}" not found.`);
    }
    const result = await activationStore.activateVersion({
      tenantId: body.tenantId,
      targetVersionId: body.targetVersionId,
      expectedEpoch: body.expectedEpoch,
      previewRunId: body.previewRunId,
      operationType: 'ROLLBACK',
      idempotencyKey: body.idempotencyKey ?? null,
      requestedBy: admin.adminId,
      reason: body.reason,
      correlationId: getCorrelationId(request),
    });
    return reply.code(result.idempotentReplay ? 200 : 202).send(result);
  });

  app.get('/v1/config/active', async (request) => {
    const query = /** @type {{ tenantId?: string }} */ (request.query ?? {});
    if (!query.tenantId) {
      throw new ValidationError('Query parameter "tenantId" is required.');
    }
    requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.CONFIG_READ,
      query.tenantId,
    );
    const active = await activationStore.getActiveConfiguration(query.tenantId);
    if (!active) {
      throw new NotFoundError(`No active configuration for tenant "${query.tenantId}".`);
    }
    return active;
  });

  app.get('/v1/replicas', async (request) => {
    const admin = await authenticateAdmin(request);
    requireAdminPermission(admin, AdminPermission.TENANT_MANAGE, null);
    const items = await activationStore.listReplicas();
    return { items, total: items.length };
  });

  app.get('/v1/replicas/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const admin = await authenticateAdmin(request);
    requireAdminPermission(admin, AdminPermission.TENANT_MANAGE, null);
    const replica = await activationStore.getReplica(id);
    if (!replica) {
      throw new NotFoundError(`Replica "${id}" not found.`);
    }
    return replica;
  });

  // --- Internal Authenticated Gateway APIs ---
  app.get('/internal/v1/config/desired', async (request) => {
    await assertInternalAuth(request, internalServiceToken, replicaPublicKeys);
    const query = /** @type {{ tenantId?: string }} */ (request.query ?? {});
    if (!query.tenantId) {
      throw new ValidationError('Query parameter "tenantId" is required.');
    }
    const active = await activationStore.getActiveConfiguration(query.tenantId);
    if (!active) {
      throw new NotFoundError(`No active configuration for tenant "${query.tenantId}".`);
    }
    return active;
  });

  app.get('/internal/v1/config/versions/:id', async (request) => {
    await assertInternalAuth(request, internalServiceToken, replicaPublicKeys);
    const { id } = /** @type {{ id: string }} */ (request.params);
    const version = await store.getVersion(id);
    if (!version) {
      throw new NotFoundError(`Configuration version "${id}" not found.`);
    }
    return version;
  });

  app.post('/internal/v1/replicas/register', async (request, reply) => {
    const body = parseBody(registerReplicaSchema, request.body);
    await assertInternalAuth(request, internalServiceToken, replicaPublicKeys, body.replicaId);
    const replica = await activationStore.registerReplica(body);
    return reply.code(201).send(replica);
  });

  app.post('/internal/v1/replicas/heartbeat', async (request) => {
    const body = parseBody(heartbeatSchema, request.body);
    await assertInternalAuth(request, internalServiceToken, replicaPublicKeys, body.replicaId);
    return activationStore.heartbeatReplica(body);
  });

  app.post('/internal/v1/replicas/acknowledge', async (request) => {
    const body = parseBody(ackSchema, request.body);
    await assertInternalAuth(request, internalServiceToken, replicaPublicKeys, body.replicaId);
    return activationStore.acknowledgeActivation(body);
  });
}
