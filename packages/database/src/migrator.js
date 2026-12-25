import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Migrator } from 'kysely';
import { DatabaseError } from '@gateforge/contracts';

/**
 * @typedef {import('kysely').MigrationProvider} MigrationProvider
 */

/**
 * Custom ESM JavaScript migration provider that imports `.js` migrations directly without transpilation.
 * @implements {MigrationProvider}
 */
class JsEsmMigrationProvider {
  /**
   * @param {string} migrationFolder
   */
  constructor(migrationFolder) {
    this.migrationFolder = resolve(migrationFolder);
  }

  /**
   * @returns {Promise<Record<string, import('kysely').Migration>>}
   */
  async getMigrations() {
    const entries = await readdir(this.migrationFolder);
    const jsFiles = entries.filter((name) => name.endsWith('.js')).sort();
    /** @type {Record<string, import('kysely').Migration>} */
    const migrations = {};

    for (const fileName of jsFiles) {
      const moduleUrl = pathToFileURL(join(this.migrationFolder, fileName)).href;
      const mod = /** @type {import('kysely').Migration} */ (await import(moduleUrl));
      if (typeof mod.up !== 'function') {
        throw new DatabaseError(`Migration ${fileName} does not export an up() function.`);
      }
      const key = fileName.slice(0, -3);
      migrations[key] = mod;
    }

    return migrations;
  }
}

/**
 * Create a Kysely Migrator configured for native ESM JavaScript migrations.
 * @param {object} options
 * @param {import('kysely').Kysely<import('./types.js').GateForgeDatabase>} options.db
 * @param {string} options.migrationFolder
 * @returns {Migrator}
 */
export function createMigrator({ db, migrationFolder }) {
  return new Migrator({
    db,
    provider: new JsEsmMigrationProvider(migrationFolder),
  });
}

/**
 * Run all pending migrations to latest.
 * @param {object} options
 * @param {import('kysely').Kysely<import('./types.js').GateForgeDatabase>} options.db
 * @param {string} options.migrationFolder
 * @returns {Promise<{ results: import('kysely').MigrationResult[] }>}
 */
export async function migrateToLatest({ db, migrationFolder }) {
  const migrator = createMigrator({ db, migrationFolder });
  const { error, results } = await migrator.migrateToLatest();
  if (error) {
    throw new DatabaseError('Database migration failed.', error);
  }
  return { results: results ?? [] };
}

/**
 * Roll back the most recently applied migration.
 * @param {object} options
 * @param {import('kysely').Kysely<import('./types.js').GateForgeDatabase>} options.db
 * @param {string} options.migrationFolder
 * @returns {Promise<{ results: import('kysely').MigrationResult[] }>}
 */
export async function migrateDown({ db, migrationFolder }) {
  const migrator = createMigrator({ db, migrationFolder });
  const { error, results } = await migrator.migrateDown();
  if (error) {
    throw new DatabaseError('Database rollback migration failed.', error);
  }
  return { results: results ?? [] };
}

/**
 * Report applied and pending migrations.
 * @param {object} options
 * @param {import('kysely').Kysely<import('./types.js').GateForgeDatabase>} options.db
 * @param {string} options.migrationFolder
 * @returns {Promise<{ applied: string[], pending: string[] }>}
 */
export async function getMigrationStatus({ db, migrationFolder }) {
  const migrator = createMigrator({ db, migrationFolder });
  const all = await migrator.getMigrations();
  /** @type {string[]} */
  const applied = [];
  /** @type {string[]} */
  const pending = [];

  for (const item of all) {
    if (item.executedAt) {
      applied.push(item.name);
    } else {
      pending.push(item.name);
    }
  }

  return { applied, pending };
}
