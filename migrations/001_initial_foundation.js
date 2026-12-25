/**
 * Phase 1 foundation migration: minimal system metadata table for migration verification.
 * Full control-plane schema (tenants, config_versions, etc.) is deferred to Phase 6.
 * @param {import('@gateforge/database').MigrationDatabase} db
 */
export async function up(db) {
  await db.schema
    .createTable('system_metadata')
    .ifNotExists()
    .addColumn('key', 'varchar(128)', (col) => col.primaryKey())
    .addColumn('value_json', 'jsonb', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .execute();
}

/**
 * @param {import('@gateforge/database').MigrationDatabase} db
 */
export async function down(db) {
  await db.schema.dropTable('system_metadata').ifExists().execute();
}
