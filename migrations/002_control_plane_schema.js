/**
 * Phase 6 control-plane schema migration (native ESM JS, zero transpilation).
 * Tables reserved for Phases 7 & 8 (fixture_suites, test_runs, config_approvals,
 * active_configurations, activations, replica_acks) are deferred to their phases.
 * @param {import('@gateforge/database').MigrationDatabase} db
 */
export async function up(db) {
  await db.schema
    .createTable('tenants')
    .ifNotExists()
    .addColumn('id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('name', 'varchar(128)', (col) => col.notNull())
    .addColumn('slug', 'varchar(64)', (col) => col.notNull().unique())
    .addColumn('status', 'varchar(24)', (col) => col.notNull().defaultTo('ACTIVE'))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .execute();

  await db.schema
    .createTable('administrators')
    .ifNotExists()
    .addColumn('id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('email', 'varchar(255)', (col) => col.notNull().unique())
    .addColumn('display_name', 'varchar(128)', (col) => col.notNull())
    .addColumn('is_super_admin', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('status', 'varchar(24)', (col) => col.notNull().defaultTo('ACTIVE'))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .execute();

  await db.schema
    .createTable('tenant_memberships')
    .ifNotExists()
    .addColumn('id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('tenant_id', 'varchar(64)', (col) =>
      col.notNull().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('administrator_id', 'varchar(64)', (col) =>
      col.notNull().references('administrators.id').onDelete('restrict'),
    )
    .addColumn('role', 'varchar(32)', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .addUniqueConstraint('uq_tenant_memberships_tenant_admin', ['tenant_id', 'administrator_id'])
    .execute();

  await db.schema
    .createTable('api_keys')
    .ifNotExists()
    .addColumn('key_id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('key_prefix', 'varchar(64)', (col) => col.notNull())
    .addColumn('key_hash_hex', 'char(64)', (col) => col.notNull())
    .addColumn('tenant_id', 'varchar(64)', (col) =>
      col.notNull().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('principal_id', 'varchar(128)', (col) => col.notNull())
    .addColumn('roles_jsonb', 'jsonb', (col) => col.notNull())
    .addColumn('scopes_jsonb', 'jsonb', (col) => col.notNull())
    .addColumn('expires_at', 'timestamptz')
    .addColumn('revoked_at', 'timestamptz')
    .addColumn('rotated_to_key_id', 'varchar(64)')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .execute();

  await db.schema
    .createIndex('idx_api_keys_tenant_created')
    .ifNotExists()
    .on('api_keys')
    .columns(['tenant_id', 'created_at'])
    .execute();

  await db.schema
    .createTable('config_drafts')
    .ifNotExists()
    .addColumn('id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('tenant_id', 'varchar(64)', (col) =>
      col.notNull().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('name', 'varchar(128)', (col) => col.notNull())
    .addColumn('base_version_id', 'varchar(64)')
    .addColumn('revision', 'integer', (col) => col.notNull().defaultTo(1))
    .addColumn('status', 'varchar(24)', (col) => col.notNull().defaultTo('DRAFT'))
    .addColumn('payload_jsonb', 'jsonb', (col) => col.notNull())
    .addColumn('created_by', 'varchar(64)', (col) => col.notNull())
    .addColumn('updated_by', 'varchar(64)', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .execute();

  await db.schema
    .createIndex('idx_config_drafts_tenant_updated')
    .ifNotExists()
    .on('config_drafts')
    .columns(['tenant_id', 'updated_at'])
    .execute();

  await db.schema
    .createTable('config_versions')
    .ifNotExists()
    .addColumn('id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('tenant_id', 'varchar(64)', (col) =>
      col.notNull().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('version', 'varchar(64)', (col) => col.notNull())
    .addColumn('digest', 'char(64)', (col) => col.notNull())
    .addColumn('state', 'varchar(24)', (col) => col.notNull().defaultTo('PUBLISHED'))
    .addColumn('payload_jsonb', 'jsonb', (col) => col.notNull())
    .addColumn('draft_id', 'varchar(64)')
    .addColumn('published_by', 'varchar(64)', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .addUniqueConstraint('uq_config_versions_tenant_version', ['tenant_id', 'version'])
    .execute();

  await db.schema
    .createIndex('idx_config_versions_tenant_created')
    .ifNotExists()
    .on('config_versions')
    .columns(['tenant_id', 'created_at'])
    .execute();

  await db.schema
    .createTable('audit_events')
    .ifNotExists()
    .addColumn('id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('tenant_id', 'varchar(64)')
    .addColumn('actor_id', 'varchar(64)', (col) => col.notNull())
    .addColumn('action', 'varchar(64)', (col) => col.notNull())
    .addColumn('resource_type', 'varchar(64)', (col) => col.notNull())
    .addColumn('resource_id', 'varchar(128)', (col) => col.notNull())
    .addColumn('correlation_id', 'varchar(64)')
    .addColumn('outcome', 'varchar(24)', (col) => col.notNull().defaultTo('SUCCESS'))
    .addColumn('metadata_jsonb', 'jsonb', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .execute();

  await db.schema
    .createIndex('idx_audit_events_tenant_created')
    .ifNotExists()
    .on('audit_events')
    .columns(['tenant_id', 'created_at'])
    .execute();
}

/**
 * @param {import('@gateforge/database').MigrationDatabase} db
 */
export async function down(db) {
  await db.schema.dropTable('audit_events').ifExists().execute();
  await db.schema.dropTable('config_versions').ifExists().execute();
  await db.schema.dropTable('config_drafts').ifExists().execute();
  await db.schema.dropTable('api_keys').ifExists().execute();
  await db.schema.dropTable('tenant_memberships').ifExists().execute();
  await db.schema.dropTable('administrators').ifExists().execute();
  await db.schema.dropTable('tenants').ifExists().execute();
}
