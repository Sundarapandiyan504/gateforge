import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiKeyService } from '@gateforge/authentication';
import { ConflictError } from '@gateforge/contracts';
import {
  createDatabaseClient,
  createPostgresApiKeyStore,
  getMigrationStatus,
  loadDatabaseConfig,
  migrateToLatest,
} from '@gateforge/database';
import { createPostgresControlPlaneStore } from '../../apps/control-api/src/postgres-store.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', 'migrations');

describe('Phase 6.1 Control-Plane PostgreSQL integration (Testcontainers)', () => {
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
  });

  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  it('applies migrations, enforces multi-replica optimistic concurrency, persists API keys & audit events', async () => {
    if (!client) {
      throw new Error('DB client not initialized');
    }
    await migrateToLatest({ db: client.db, migrationFolder: MIGRATIONS_DIR });
    // Repeated execution is idempotent
    await migrateToLatest({ db: client.db, migrationFolder: MIGRATIONS_DIR });
    const status = await getMigrationStatus({ db: client.db, migrationFolder: MIGRATIONS_DIR });
    expect(status.applied).toContain('001_initial_foundation');
    expect(status.applied).toContain('002_control_plane_schema');

    // Two independent store instances representing two control-api replicas
    const replica1 = createPostgresControlPlaneStore(client.db);
    const replica2 = createPostgresControlPlaneStore(client.db);

    const tenant = await replica1.createTenant({
      name: 'PG Demo',
      slug: 'pg-demo',
      actorId: 'adm-super',
      correlationId: 'c1',
    });

    // Duplicate slug rejected across replicas
    await expect(
      replica2.createTenant({
        name: 'PG Demo Dup',
        slug: 'pg-demo',
        actorId: 'adm-super',
        correlationId: 'c2',
      }),
    ).rejects.toThrow(ConflictError);

    const draft = await replica1.createDraft({
      tenantId: tenant.id,
      name: 'v1 draft',
      baseVersionId: null,
      payload: { version: '1.0.0', upstreams: [], routes: [] },
      actorId: 'adm-1',
      correlationId: 'c3',
    });

    // Concurrent optimistic update across two replicas: exactly 1 succeeds, 1 gets ConflictError (409)
    const outcomes = await Promise.allSettled([
      replica1.updateDraft({
        id: draft.id,
        tenantId: tenant.id,
        expectedRevision: 1,
        name: 'r1 edit',
        actorId: 'adm-1',
        correlationId: 'c4',
      }),
      replica2.updateDraft({
        id: draft.id,
        tenantId: tenant.id,
        expectedRevision: 1,
        name: 'r2 edit',
        actorId: 'adm-2',
        correlationId: 'c5',
      }),
    ]);
    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    const rejected = outcomes.filter((o) => o.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(/** @type {PromiseRejectedResult} */ (rejected[0]).reason).toBeInstanceOf(ConflictError);

    // Immutable publish + duplicate version rejection
    const published = await replica1.publishVersion({
      tenantId: tenant.id,
      draftId: draft.id,
      expectedRevision: 2,
      version: '1.0.0',
      digest: 'a'.repeat(64),
      payload: { version: '1.0.0', upstreams: [], routes: [] },
      actorId: 'adm-1',
      correlationId: 'c6',
    });
    expect(published.state).toBe('PUBLISHED');
    await expect(
      replica2.publishVersion({
        tenantId: tenant.id,
        draftId: draft.id,
        expectedRevision: 2,
        version: '1.0.0',
        digest: 'a'.repeat(64),
        payload: { version: '1.0.0', upstreams: [], routes: [] },
        actorId: 'adm-2',
        correlationId: 'c7',
      }),
    ).rejects.toThrow(ConflictError);

    // Durable API key persistence + rotation + revocation
    const apiKeyService = createApiKeyService({
      hmacSecret: 'pg-integration-hmac-secret-32-bytes',
      store: createPostgresApiKeyStore(client.db),
    });
    const created = await apiKeyService.createKey({
      tenantId: tenant.id,
      principalId: 'svc-pg',
      scopes: ['orders:read'],
    });
    expect((await apiKeyService.verifyKey(created.rawKey)).tenantId).toBe(tenant.id);

    const rotated = await apiKeyService.rotateKey(created.metadata.keyId, { actor: 'test' });
    await expect(apiKeyService.verifyKey(created.rawKey)).rejects.toThrow('revoked');
    expect((await apiKeyService.verifyKey(rotated.rawKey)).credentialId).toBe(
      rotated.metadata.keyId,
    );

    const audits = await replica2.listAuditEvents({ tenantId: tenant.id, limit: 20, offset: 0 });
    expect(audits.total).toBeGreaterThanOrEqual(4);
  });
});
