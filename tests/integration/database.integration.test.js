import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDatabaseClient,
  getMigrationStatus,
  loadDatabaseConfig,
  migrateDown,
  migrateToLatest,
} from '@gateforge/database';
import { DatabaseError } from '@gateforge/contracts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', 'migrations');

describe('PostgreSQL integration (Testcontainers)', () => {
  /** @type {import('@testcontainers/postgresql').StartedPostgreSqlContainer | undefined} */
  let container;
  /** @type {import('@gateforge/database').DatabaseClient | undefined} */
  let client;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:17-alpine').start();
    const config = loadDatabaseConfig({
      PGHOST: container.getHost(),
      PGPORT: String(container.getPort()),
      PGDATABASE: container.getDatabase(),
      PGUSER: container.getUsername(),
      PGPASSWORD: container.getPassword(),
      PGPOOL_MAX: '5',
    });
    client = createDatabaseClient({ config });
  });

  afterAll(async () => {
    if (client) {
      await client.close();
    }
    if (container) {
      await container.stop();
    }
  });

  it('passes health check and applies/reverts foundation migrations', async () => {
    if (!client) {
      throw new Error('Database client not initialized');
    }
    const health = await client.checkHealth(3000);
    expect(health.status).toBe('ok');

    const before = await getMigrationStatus({ db: client.db, migrationFolder: MIGRATIONS_DIR });
    expect(before.pending).toContain('001_initial_foundation');

    await migrateToLatest({ db: client.db, migrationFolder: MIGRATIONS_DIR });
    const afterUp = await getMigrationStatus({ db: client.db, migrationFolder: MIGRATIONS_DIR });
    expect(afterUp.applied).toContain('001_initial_foundation');
    expect(afterUp.pending).toHaveLength(0);

    await migrateDown({ db: client.db, migrationFolder: MIGRATIONS_DIR });
    const afterDownFour = await getMigrationStatus({
      db: client.db,
      migrationFolder: MIGRATIONS_DIR,
    });
    expect(afterDownFour.pending).toContain('004_distributed_activation_schema');

    await migrateDown({ db: client.db, migrationFolder: MIGRATIONS_DIR });
    const afterDownThree = await getMigrationStatus({
      db: client.db,
      migrationFolder: MIGRATIONS_DIR,
    });
    expect(afterDownThree.pending).toContain('003_policy_preview_schema');

    await migrateDown({ db: client.db, migrationFolder: MIGRATIONS_DIR });
    const afterDownOne = await getMigrationStatus({
      db: client.db,
      migrationFolder: MIGRATIONS_DIR,
    });
    expect(afterDownOne.pending).toContain('002_control_plane_schema');

    await migrateDown({ db: client.db, migrationFolder: MIGRATIONS_DIR });
    const afterDownTwo = await getMigrationStatus({
      db: client.db,
      migrationFolder: MIGRATIONS_DIR,
    });
    expect(afterDownTwo.pending).toContain('001_initial_foundation');

    await migrateToLatest({ db: client.db, migrationFolder: MIGRATIONS_DIR });
  });

  it('rolls back failed transactions cleanly', async () => {
    if (!client) {
      throw new Error('Database client not initialized');
    }

    await expect(
      client.withTransaction(async (trx) => {
        await trx
          .insertInto('system_metadata')
          .values({ key: 'tx-rollback-test', value_json: { ok: true } })
          .execute();
        throw new Error('force rollback');
      }),
    ).rejects.toThrow(DatabaseError);

    const rows = await client.db
      .selectFrom('system_metadata')
      .selectAll()
      .where('key', '=', 'tx-rollback-test')
      .execute();
    expect(rows).toHaveLength(0);
  });
});
