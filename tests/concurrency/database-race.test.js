import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthMode } from '@gateforge/authentication';
import { ConflictError, computeCanonicalDigest } from '@gateforge/contracts';
import { createDatabaseClient, loadDatabaseConfig, migrateToLatest } from '@gateforge/database';
import { compilePolicySnapshot, runPolicyImpactPreview } from '@gateforge/policy-core';
import { createPostgresControlPlaneStore } from '../../apps/control-api/src/postgres-store.js';
import { createPostgresPreviewStore } from '../../apps/control-api/src/modules/preview-store.js';
import { createPostgresActivationStore } from '../../apps/control-api/src/modules/activation-store.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', 'migrations');

describe('Phase 11 PostgreSQL Concurrency & Race Stress (Testcontainers)', () => {
  /** @type {import('@testcontainers/postgresql').StartedPostgreSqlContainer | undefined} */
  let pg;
  /** @type {import('@gateforge/database').DatabaseClient | undefined} */
  let dbClient;

  beforeAll(async () => {
    pg = await new PostgreSqlContainer('postgres:17-alpine').start();
    dbClient = createDatabaseClient({
      config: loadDatabaseConfig({
        PGHOST: pg.getHost(),
        PGPORT: String(pg.getPort()),
        PGDATABASE: pg.getDatabase(),
        PGUSER: pg.getUsername(),
        PGPASSWORD: pg.getPassword(),
      }),
    });
    await migrateToLatest({ db: dbClient.db, migrationFolder: MIGRATIONS_DIR });
  });

  afterAll(async () => {
    await dbClient?.close();
    await pg?.stop();
  });

  it('maintains optimistic revision invariants across 5 repeated 4-way draft races', async () => {
    if (!dbClient) throw new Error('DB not ready');
    const cp = createPostgresControlPlaneStore(dbClient.db);
    const tenant = await cp.createTenant({
      name: 'Race Corp',
      slug: 'race-corp',
      actorId: 'adm-super',
      correlationId: 'race-1',
    });

    for (let round = 1; round <= 5; round++) {
      const draft = await cp.createDraft({
        tenantId: tenant.id,
        name: `round-${round}`,
        baseVersionId: null,
        payload: { version: '1.0.0', upstreams: [], routes: [] },
        actorId: 'adm-1',
        correlationId: `r-${round}`,
      });
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, (_, i) =>
          cp.updateDraft({
            id: draft.id,
            tenantId: tenant.id,
            expectedRevision: 1,
            name: `winner-${round}-${i}`,
            actorId: `adm-${i}`,
            correlationId: `r-${round}-${i}`,
          }),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(rejected).toHaveLength(3);
      for (const r of rejected) {
        expect(/** @type {PromiseRejectedResult} */ (r).reason).toBeInstanceOf(ConflictError);
      }
    }
  });

  it('serializes 3 concurrent replica acks cleanly to CONVERGED via FOR UPDATE lock', async () => {
    if (!dbClient) throw new Error('DB not ready');
    const cp = createPostgresControlPlaneStore(dbClient.db);
    const prv = createPostgresPreviewStore(dbClient.db);
    const act = createPostgresActivationStore(dbClient.db);

    const tenant = await cp.createTenant({
      name: 'Ack Race Corp',
      slug: 'ack-race-corp',
      actorId: 'adm-super',
      correlationId: 'ack-1',
    });
    const cfg = {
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
      ],
    };
    const digest = computeCanonicalDigest(cfg);
    const draft = await cp.createDraft({
      tenantId: tenant.id,
      name: 'v1',
      baseVersionId: null,
      payload: cfg,
      actorId: 'adm-editor',
      correlationId: 'ack-2',
    });
    const ver = await cp.publishVersion({
      tenantId: tenant.id,
      draftId: draft.id,
      expectedRevision: 1,
      version: '1.0.0',
      digest,
      payload: cfg,
      actorId: 'adm-editor',
      correlationId: 'ack-3',
    });
    const suitePayload = {
      name: 'ack-suite',
      version: '1.0.0',
      fixtures: [
        {
          id: 'ok',
          description: 'ok',
          request: { method: 'GET', host: 'api.gateforge.local', path: '/api/orders' },
          expected: { allowed: true, statusCode: 200 },
          mandatory: true,
          tags: ['orders'],
        },
      ],
    };
    const suite = await prv.createFixtureSuite({
      tenantId: tenant.id,
      name: 'ack-suite',
      description: '',
      payload: suitePayload,
      actorId: 'adm-editor',
    });
    const sv = await prv.publishFixtureSuiteVersion({
      tenantId: tenant.id,
      suiteId: suite.id,
      version: '1.0.0',
      digest: 'f'.repeat(64),
      payload: suitePayload,
      fixtureCount: 1,
      actorId: 'adm-editor',
    });
    const res = runPolicyImpactPreview({
      tenantId: tenant.id,
      baselineVersionId: null,
      baselineDigest: null,
      baselineSnapshot: null,
      candidateVersionId: ver.id,
      candidateDigest: digest,
      candidateSnapshot: compilePolicySnapshot(cfg),
      candidateAuthPolicies: {
        'orders-public': {
          mode: AuthMode.PUBLIC,
          requiredRoles: [],
          requiredScopes: [],
          allowedTenants: [],
          forwardedHeaders: [],
        },
      },
      fixtureSuiteVersionId: sv.id,
      fixtureSuiteDigest: sv.digest,
      fixtureSuite: sv.payload,
    });
    const run = await prv.createCompletedPreview({
      tenantId: tenant.id,
      baselineVersionId: null,
      baselineDigest: null,
      candidateVersionId: ver.id,
      candidateDigest: digest,
      fixtureSuiteVersionId: sv.id,
      fixtureSuiteDigest: sv.digest,
      evaluatorVersion: res.evaluatorVersion,
      blockingPolicyVersion: res.blockingPolicyVersion,
      status: res.status,
      verdict: res.verdict,
      summary: res.summary,
      findings: res.findings,
      reportDigest: res.evidenceDigest,
      requestedBy: 'adm-editor',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await prv.recordApproval({
      tenantId: tenant.id,
      previewRunId: run.id,
      candidateVersionId: ver.id,
      candidateDigest: digest,
      evidenceDigest: res.evidenceDigest,
      decision: 'APPROVED',
      reason: 'ok',
      decidedBy: 'adm-reviewer',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const activated = await act.activateVersion({
      tenantId: tenant.id,
      targetVersionId: ver.id,
      expectedEpoch: 0,
      previewRunId: run.id,
      requestedBy: 'adm-reviewer',
      reason: '3-way ack race',
    });

    const replicaIds = ['gw-a', 'gw-b', 'gw-c'];
    for (const rid of replicaIds) {
      await act.registerReplica({ replicaId: rid, instanceSessionId: `${rid}-sess` });
    }

    await Promise.all(
      replicaIds.map((rid) =>
        act.acknowledgeActivation({
          activationId: activated.activation.id,
          replicaId: rid,
          instanceSessionId: `${rid}-sess`,
          epoch: 1,
          digest,
          status: 'APPLIED',
        }),
      ),
    );
    const finalAct = await act.getActivation(activated.activation.id);
    expect(finalAct?.status).toBe('CONVERGED');
  });
});
