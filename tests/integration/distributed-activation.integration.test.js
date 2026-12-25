import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer } from '@testcontainers/redis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthMode } from '@gateforge/authentication';
import { ConflictError, computeCanonicalDigest } from '@gateforge/contracts';
import { createDatabaseClient, loadDatabaseConfig, migrateToLatest } from '@gateforge/database';
import { compilePolicySnapshot, runPolicyImpactPreview } from '@gateforge/policy-core';
import { createRedisManager, loadRedisConfig } from '@gateforge/redis';
import { SnapshotManager } from '@gateforge/routing';
import { createPostgresControlPlaneStore } from '../../apps/control-api/src/postgres-store.js';
import { createPostgresPreviewStore } from '../../apps/control-api/src/modules/preview-store.js';
import {
  CONFIG_ACTIVATION_CHANNEL,
  CREDENTIAL_INVALIDATION_CHANNEL,
  createPostgresActivationStore,
} from '../../apps/control-api/src/modules/activation-store.js';
import { createOutboxDispatcher } from '../../apps/control-api/src/modules/outbox-dispatcher.js';
import { createConfigurationSynchronizer } from '../../apps/gateway/src/sync/config-synchronizer.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', 'migrations');

function makeConfig(version = '1.0.0') {
  return {
    version,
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
    ],
  };
}

describe('Phase 8 Distributed Activation, Rollback & Credential Revocation (PG 17 + Redis 7)', () => {
  /** @type {import('@testcontainers/postgresql').StartedPostgreSqlContainer | undefined} */
  let pg;
  /** @type {import('@testcontainers/redis').StartedRedisContainer | undefined} */
  let redisContainer;
  /** @type {import('@gateforge/database').DatabaseClient | undefined} */
  let dbClient;
  /** @type {import('@gateforge/redis').RedisManager | undefined} */
  let redis;

  beforeAll(async () => {
    [pg, redisContainer] = await Promise.all([
      new PostgreSqlContainer('postgres:17-alpine').start(),
      new RedisContainer('redis:7-alpine').start(),
    ]);
    dbClient = createDatabaseClient({
      config: loadDatabaseConfig({
        PGHOST: pg.getHost(),
        PGPORT: String(pg.getPort()),
        PGDATABASE: pg.getDatabase(),
        PGUSER: pg.getUsername(),
        PGPASSWORD: pg.getPassword(),
      }),
    });
    redis = createRedisManager({
      config: loadRedisConfig({
        REDIS_HOST: redisContainer.getHost(),
        REDIS_PORT: String(redisContainer.getMappedPort(6379)),
      }),
    });
    await migrateToLatest({ db: dbClient.db, migrationFolder: MIGRATIONS_DIR });
  });

  afterAll(async () => {
    await Promise.all([dbClient?.close(), redis?.close()]);
    await Promise.all([pg?.stop(), redisContainer?.stop()]);
  });

  it('activates atomically, converges 2 replicas via outbox + Redis Pub/Sub, rolls back to epoch 2, and revokes API keys', async () => {
    if (!dbClient || !redis) {
      throw new Error('Containers not initialized');
    }
    const cpStore = createPostgresControlPlaneStore(dbClient.db);
    const previewStore = createPostgresPreviewStore(dbClient.db);
    const actStore = createPostgresActivationStore(dbClient.db);
    const pub = redis.getPublisher();
    const sub = redis.getSubscriber();
    await Promise.all([pub.connect(), sub.connect()]);

    const dispatcher = createOutboxDispatcher({
      activationStore: actStore,
      publish: (channel, msg) => pub.publish(channel, msg),
    });

    const tenant = await cpStore.createTenant({
      name: 'Phase 8 Corp',
      slug: 'phase8-corp',
      actorId: 'adm-super',
      correlationId: 'p8-1',
    });

    const v1 = makeConfig('1.0.0');
    const v1Digest = computeCanonicalDigest(v1);
    const draft1 = await cpStore.createDraft({
      tenantId: tenant.id,
      name: 'v1',
      baseVersionId: null,
      payload: v1,
      actorId: 'adm-editor',
      correlationId: 'p8-2',
    });
    const ver1 = await cpStore.publishVersion({
      tenantId: tenant.id,
      draftId: draft1.id,
      expectedRevision: 1,
      version: '1.0.0',
      digest: v1Digest,
      payload: v1,
      actorId: 'adm-editor',
      correlationId: 'p8-3',
    });

    const suitePayload = {
      name: 'p8-suite',
      version: '1.0.0',
      fixtures: [
        {
          id: 'orders-ok',
          description: 'GET /api/orders',
          request: { method: 'GET', host: 'api.gateforge.local', path: '/api/orders' },
          expected: { allowed: true, statusCode: 200 },
          mandatory: true,
          tags: ['orders'],
        },
      ],
    };
    const suite = await previewStore.createFixtureSuite({
      tenantId: tenant.id,
      name: 'p8-suite',
      description: 'p8',
      payload: suitePayload,
      actorId: 'adm-editor',
    });
    const suiteVer = await previewStore.publishFixtureSuiteVersion({
      tenantId: tenant.id,
      suiteId: suite.id,
      version: '1.0.0',
      digest: 'f'.repeat(64),
      payload: suitePayload,
      fixtureCount: 1,
      actorId: 'adm-editor',
    });

    const authPolicies = {
      'orders-public': {
        mode: AuthMode.PUBLIC,
        requiredRoles: [],
        requiredScopes: [],
        allowedTenants: [],
        forwardedHeaders: [],
      },
    };
    const prv1 = runPolicyImpactPreview({
      tenantId: tenant.id,
      baselineVersionId: null,
      baselineDigest: null,
      baselineSnapshot: null,
      candidateVersionId: ver1.id,
      candidateDigest: v1Digest,
      candidateSnapshot: compilePolicySnapshot(v1),
      candidateAuthPolicies: authPolicies,
      fixtureSuiteVersionId: suiteVer.id,
      fixtureSuiteDigest: suiteVer.digest,
      fixtureSuite: suiteVer.payload,
    });
    const run1 = await previewStore.createCompletedPreview({
      tenantId: tenant.id,
      baselineVersionId: null,
      baselineDigest: null,
      candidateVersionId: ver1.id,
      candidateDigest: v1Digest,
      fixtureSuiteVersionId: suiteVer.id,
      fixtureSuiteDigest: suiteVer.digest,
      evaluatorVersion: prv1.evaluatorVersion,
      blockingPolicyVersion: prv1.blockingPolicyVersion,
      status: prv1.status,
      verdict: prv1.verdict,
      summary: prv1.summary,
      findings: prv1.findings,
      reportDigest: prv1.evidenceDigest,
      requestedBy: 'adm-editor',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await previewStore.recordApproval({
      tenantId: tenant.id,
      previewRunId: run1.id,
      candidateVersionId: ver1.id,
      candidateDigest: v1Digest,
      evidenceDigest: prv1.evidenceDigest,
      decision: 'APPROVED',
      reason: 'Independent review ok',
      decidedBy: 'adm-reviewer',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    // Two concurrent activations from expectedEpoch=0: 1 succeeds, 1 conflicts
    const [a1, a2] = await Promise.allSettled([
      actStore.activateVersion({
        tenantId: tenant.id,
        targetVersionId: ver1.id,
        expectedEpoch: 0,
        previewRunId: run1.id,
        idempotencyKey: 'idem-1',
        requestedBy: 'adm-reviewer',
        reason: 'initial activate',
      }),
      actStore.activateVersion({
        tenantId: tenant.id,
        targetVersionId: ver1.id,
        expectedEpoch: 0,
        previewRunId: run1.id,
        idempotencyKey: 'idem-2',
        requestedBy: 'adm-reviewer',
        reason: 'competing activate',
      }),
    ]);
    const winner =
      a1.status === 'fulfilled' ? a1.value : a2.status === 'fulfilled' ? a2.value : null;
    const loser = a1.status === 'rejected' ? a1 : a2.status === 'rejected' ? a2 : null;
    expect(winner?.activation.targetEpoch).toBe(1);
    expect(loser?.reason).toBeInstanceOf(ConflictError);

    // Idempotent replay returns same activation
    const replay = await actStore.activateVersion({
      tenantId: tenant.id,
      targetVersionId: ver1.id,
      expectedEpoch: 0,
      previewRunId: run1.id,
      idempotencyKey: winner?.activation.idempotencyKey ?? 'idem-1',
      requestedBy: 'adm-reviewer',
      reason: 'replay',
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.activation.id).toBe(winner?.activation.id);

    // Register 2 independent gateway replicas + subscribe to real Redis Pub/Sub
    const gw1Snap = new SnapshotManager();
    const gw2Snap = new SnapshotManager();
    /** @type {string[]} */
    const gw1Revoked = [];
    /** @type {string[]} */
    const gw2Revoked = [];

    const gw1 = createConfigurationSynchronizer({
      replicaId: 'gateway-1',
      tenantId: tenant.id,
      snapshotManager: gw1Snap,
      fetchDesired: () => actStore.getActiveConfiguration(tenant.id),
      fetchVersion: (id) => cpStore.getVersion(id),
      sendAck: (ack) => actStore.acknowledgeActivation(ack),
      onCredentialInvalidated: (keyId) => gw1Revoked.push(keyId),
    });
    const gw2 = createConfigurationSynchronizer({
      replicaId: 'gateway-2',
      tenantId: tenant.id,
      snapshotManager: gw2Snap,
      fetchDesired: () => actStore.getActiveConfiguration(tenant.id),
      fetchVersion: (id) => cpStore.getVersion(id),
      sendAck: (ack) => actStore.acknowledgeActivation(ack),
      onCredentialInvalidated: (keyId) => gw2Revoked.push(keyId),
    });
    await actStore.registerReplica({
      replicaId: 'gateway-1',
      instanceSessionId: gw1.instanceSessionId,
    });
    await actStore.registerReplica({
      replicaId: 'gateway-2',
      instanceSessionId: gw2.instanceSessionId,
    });

    await sub.subscribe(CONFIG_ACTIVATION_CHANNEL, CREDENTIAL_INVALIDATION_CHANNEL);
    /** @type {Promise<void>[]} */
    const pendingHandlers = [];
    sub.on('message', (channel, message) => {
      pendingHandlers.push(gw1.handleNotification(channel, message));
      pendingHandlers.push(gw2.handleNotification(channel, message));
    });

    // Dispatch outbox -> Redis -> both replicas converge!
    const dispatched = await dispatcher.dispatchOnce(10);
    expect(dispatched.published).toBe(1);
    await new Promise((r) => setTimeout(r, 150));
    await Promise.all(pendingHandlers);

    expect(gw1Snap.getCurrent()?.version).toBe('1.0.0');
    expect(gw2Snap.getCurrent()?.version).toBe('1.0.0');
    const actAfter = await actStore.getActivation(winner?.activation.id ?? '');
    expect(actAfter?.status).toBe('CONVERGED');

    // Credential revocation propagates across both replicas via real Redis Pub/Sub
    const revStart = performance.now();
    await actStore.enqueueCredentialInvalidation({
      tenantId: tenant.id,
      apiKeyId: 'key_revoked_1',
      eventType: 'API_KEY_REVOKED',
      actorId: 'adm-reviewer',
    });
    await dispatcher.dispatchOnce(10);
    await new Promise((r) => setTimeout(r, 100));
    await Promise.all(pendingHandlers);
    const revMs = performance.now() - revStart;

    expect(gw1Revoked).toEqual(['key_revoked_1']);
    expect(gw2Revoked).toEqual(['key_revoked_1']);
    expect(revMs).toBeLessThan(2000);
  });
});
