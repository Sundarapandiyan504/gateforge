import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthMode } from '@gateforge/authentication';
import { ConflictError } from '@gateforge/contracts';
import { createDatabaseClient, loadDatabaseConfig, migrateToLatest } from '@gateforge/database';
import {
  BLOCKING_POLICY_VERSION,
  EVALUATOR_VERSION,
  Verdict,
  compilePolicySnapshot,
  evaluateActivationEligibility,
  runPolicyImpactPreview,
} from '@gateforge/policy-core';
import { createPostgresControlPlaneStore } from '../../apps/control-api/src/postgres-store.js';
import { createPostgresPreviewStore } from '../../apps/control-api/src/modules/preview-store.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', 'migrations');

describe('Phase 7 Policy Preview PostgreSQL integration (Testcontainers)', () => {
  /** @type {import('@testcontainers/postgresql').StartedPostgreSqlContainer | undefined} */
  let container;
  /** @type {import('@gateforge/database').DatabaseClient | undefined} */
  let client;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:17-alpine').start();
    client = createDatabaseClient({
      config: loadDatabaseConfig({
        PGHOST: container.getHost(),
        PGPORT: String(container.getPort()),
        PGDATABASE: container.getDatabase(),
        PGUSER: container.getUsername(),
        PGPASSWORD: container.getPassword(),
      }),
    });
    await migrateToLatest({ db: client.db, migrationFolder: MIGRATIONS_DIR });
  });

  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  it('persists fixture suite versions, atomic preview runs + findings, and evidence-bound approvals', async () => {
    if (!client) {
      throw new Error('DB client not initialized');
    }
    const cpStore = createPostgresControlPlaneStore(client.db);
    const previewStore = createPostgresPreviewStore(client.db);

    const tenant = await cpStore.createTenant({
      name: 'Preview PG',
      slug: 'preview-pg',
      actorId: 'adm-super',
      correlationId: 'p7-1',
    });

    const configPayload = {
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

    const draft = await cpStore.createDraft({
      tenantId: tenant.id,
      name: 'v1',
      baseVersionId: null,
      payload: configPayload,
      actorId: 'adm-editor',
      correlationId: 'p7-2',
    });
    const compiled = compilePolicySnapshot(configPayload);
    const version = await cpStore.publishVersion({
      tenantId: tenant.id,
      draftId: draft.id,
      expectedRevision: 1,
      version: '1.0.0',
      digest: compiled.digest,
      payload: configPayload,
      actorId: 'adm-editor',
      correlationId: 'p7-3',
    });

    const suitePayload = {
      name: 'pg-suite',
      version: '1.0.0',
      fixtures: [
        {
          id: 'orders-ok',
          description: 'GET /api/orders allowed',
          request: { method: 'GET', host: 'api.gateforge.local', path: '/api/orders' },
          expected: { allowed: true, statusCode: 200 },
          mandatory: true,
          tags: ['orders'],
        },
      ],
    };
    const suite = await previewStore.createFixtureSuite({
      tenantId: tenant.id,
      name: 'pg-suite',
      description: 'PG integration fixture suite',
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
    // Duplicate immutable fixture version rejected
    await expect(
      previewStore.publishFixtureSuiteVersion({
        tenantId: tenant.id,
        suiteId: suite.id,
        version: '1.0.0',
        digest: 'f'.repeat(64),
        payload: suitePayload,
        fixtureCount: 1,
        actorId: 'adm-editor',
      }),
    ).rejects.toThrow(ConflictError);

    const preview = runPolicyImpactPreview({
      tenantId: tenant.id,
      baselineVersionId: null,
      baselineDigest: null,
      baselineSnapshot: null,
      candidateVersionId: version.id,
      candidateDigest: version.digest,
      candidateSnapshot: compiled,
      candidateAuthPolicies: {
        'orders-public': {
          mode: AuthMode.PUBLIC,
          requiredRoles: [],
          requiredScopes: [],
          allowedTenants: [],
          forwardedHeaders: [],
        },
      },
      fixtureSuiteVersionId: suiteVer.id,
      fixtureSuiteDigest: suiteVer.digest,
      fixtureSuite: suiteVer.payload,
    });
    expect(preview.verdict).toBe(Verdict.REQUIRES_REVIEW);

    const run = await previewStore.createCompletedPreview({
      tenantId: tenant.id,
      baselineVersionId: null,
      baselineDigest: null,
      candidateVersionId: version.id,
      candidateDigest: version.digest,
      fixtureSuiteVersionId: suiteVer.id,
      fixtureSuiteDigest: suiteVer.digest,
      evaluatorVersion: preview.evaluatorVersion,
      blockingPolicyVersion: preview.blockingPolicyVersion,
      status: preview.status,
      verdict: preview.verdict,
      summary: preview.summary,
      findings: preview.findings,
      reportDigest: preview.evidenceDigest,
      requestedBy: 'adm-editor',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const findings = await previewStore.listPreviewFindings(run.id);
    expect(findings.length).toBeGreaterThan(0);

    const approval = await previewStore.recordApproval({
      tenantId: tenant.id,
      previewRunId: run.id,
      candidateVersionId: version.id,
      candidateDigest: version.digest,
      evidenceDigest: preview.evidenceDigest,
      decision: 'APPROVED',
      reason: 'Approved in PG integration test',
      decidedBy: 'adm-reviewer',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const elig = evaluateActivationEligibility({
      previewRun: run,
      approval,
      currentBaselineDigest: null,
      currentCandidateDigest: version.digest,
      currentFixtureSuiteDigest: suiteVer.digest,
      currentEvaluatorVersion: EVALUATOR_VERSION,
      currentBlockingPolicyVersion: BLOCKING_POLICY_VERSION,
    });
    expect(elig.eligible).toBe(true);
  });
});
