export { createDatabaseClient, describeDatabaseTarget, loadDatabaseConfig } from './client.js';
export { createMigrator, getMigrationStatus, migrateDown, migrateToLatest } from './migrator.js';
export { createPostgresApiKeyStore } from './api-key-store.js';

/**
 * @typedef {import('./client.js').DatabaseClient} DatabaseClient
 * @typedef {import('./types.js').GateForgeDatabase} GateForgeDatabase
 * @typedef {import('kysely').Kysely<Record<string, unknown>>} MigrationDatabase
 * @typedef {import('kysely').Kysely<GateForgeDatabase>} GateForgeKysely
 * @typedef {import('kysely').Transaction<GateForgeDatabase>} GateForgeTransaction
 * @typedef {import('kysely').Selectable<GateForgeDatabase['tenants']>} TenantRow
 * @typedef {import('kysely').Updateable<GateForgeDatabase['tenants']>} TenantUpdate
 * @typedef {import('kysely').Selectable<GateForgeDatabase['config_drafts']>} DraftRow
 * @typedef {import('kysely').Updateable<GateForgeDatabase['config_drafts']>} DraftUpdate
 * @typedef {import('kysely').Selectable<GateForgeDatabase['config_versions']>} ConfigVersionRow
 * @typedef {import('kysely').Selectable<GateForgeDatabase['audit_events']>} AuditEventRow
 */
