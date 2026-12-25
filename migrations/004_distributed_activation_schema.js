/**
 * Phase 8 distributed configuration activation schema migration (native ESM JS).
 * Adds authoritative active pointers, monotonic activation history, gateway replica
 * tracking, replica acknowledgements, and transactional outbox.
 * @param {import('@gateforge/database').MigrationDatabase} db
 */
export async function up(db) {
  await db.schema
    .createTable('active_configurations')
    .ifNotExists()
    .addColumn('tenant_id', 'varchar(64)', (col) =>
      col.primaryKey().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('configuration_version_id', 'varchar(64)', (col) =>
      col.notNull().references('config_versions.id').onDelete('restrict'),
    )
    .addColumn('configuration_digest', 'char(64)', (col) => col.notNull())
    .addColumn('activation_epoch', 'integer', (col) => col.notNull().defaultTo(0))
    .addColumn('activation_id', 'varchar(64)', (col) => col.notNull())
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .execute();

  await db.schema
    .createTable('config_activations')
    .ifNotExists()
    .addColumn('id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('tenant_id', 'varchar(64)', (col) =>
      col.notNull().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('previous_version_id', 'varchar(64)')
    .addColumn('target_version_id', 'varchar(64)', (col) =>
      col.notNull().references('config_versions.id').onDelete('restrict'),
    )
    .addColumn('previous_epoch', 'integer', (col) => col.notNull().defaultTo(0))
    .addColumn('target_epoch', 'integer', (col) => col.notNull())
    .addColumn('preview_run_id', 'varchar(64)', (col) =>
      col.notNull().references('preview_runs.id').onDelete('restrict'),
    )
    .addColumn('approval_id', 'varchar(64)')
    .addColumn('evidence_digest', 'char(64)', (col) => col.notNull())
    .addColumn('operation_type', 'varchar(16)', (col) => col.notNull().defaultTo('ACTIVATE'))
    .addColumn('status', 'varchar(24)', (col) => col.notNull().defaultTo('COMMITTED'))
    .addColumn('idempotency_key', 'varchar(128)')
    .addColumn('requested_by', 'varchar(64)', (col) => col.notNull())
    .addColumn('reason', 'varchar(512)', (col) => col.notNull().defaultTo(''))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .addColumn('completed_at', 'timestamptz')
    .addUniqueConstraint('uq_config_activations_tenant_epoch', ['tenant_id', 'target_epoch'])
    .addUniqueConstraint('uq_config_activations_tenant_idem', ['tenant_id', 'idempotency_key'])
    .execute();

  await db.schema
    .createIndex('idx_config_activations_tenant_created')
    .ifNotExists()
    .on('config_activations')
    .columns(['tenant_id', 'created_at'])
    .execute();

  await db.schema
    .createTable('gateway_replicas')
    .ifNotExists()
    .addColumn('replica_id', 'varchar(128)', (col) => col.primaryKey())
    .addColumn('instance_session_id', 'varchar(128)', (col) => col.notNull())
    .addColumn('deployment_group', 'varchar(64)', (col) => col.notNull().defaultTo('default'))
    .addColumn('readiness_status', 'varchar(24)', (col) => col.notNull().defaultTo('READY'))
    .addColumn('gateway_version', 'varchar(32)', (col) => col.notNull().defaultTo('0.1.0'))
    .addColumn('last_heartbeat_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .addColumn('started_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .execute();

  await db.schema
    .createTable('replica_acks')
    .ifNotExists()
    .addColumn('activation_id', 'varchar(64)', (col) =>
      col.notNull().references('config_activations.id').onDelete('restrict'),
    )
    .addColumn('replica_id', 'varchar(128)', (col) => col.notNull())
    .addColumn('instance_session_id', 'varchar(128)', (col) => col.notNull())
    .addColumn('applied_epoch', 'integer', (col) => col.notNull())
    .addColumn('applied_digest', 'char(64)', (col) => col.notNull())
    .addColumn('status', 'varchar(24)', (col) => col.notNull())
    .addColumn('error_code', 'varchar(64)')
    .addColumn('acknowledged_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .addPrimaryKeyConstraint('pk_replica_acks', [
      'activation_id',
      'replica_id',
      'instance_session_id',
    ])
    .execute();

  await db.schema
    .createTable('configuration_outbox')
    .ifNotExists()
    .addColumn('id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('event_type', 'varchar(64)', (col) => col.notNull())
    .addColumn('aggregate_id', 'varchar(64)', (col) => col.notNull())
    .addColumn('tenant_id', 'varchar(64)', (col) =>
      col.notNull().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('payload_jsonb', 'jsonb', (col) => col.notNull())
    .addColumn('status', 'varchar(24)', (col) => col.notNull().defaultTo('PENDING'))
    .addColumn('attempt_count', 'integer', (col) => col.notNull().defaultTo(0))
    .addColumn('next_attempt_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .addColumn('published_at', 'timestamptz')
    .execute();

  await db.schema
    .createIndex('idx_configuration_outbox_status_next')
    .ifNotExists()
    .on('configuration_outbox')
    .columns(['status', 'next_attempt_at'])
    .execute();
}

/**
 * @param {import('@gateforge/database').MigrationDatabase} db
 */
export async function down(db) {
  await db.schema.dropTable('configuration_outbox').ifExists().execute();
  await db.schema.dropTable('replica_acks').ifExists().execute();
  await db.schema.dropTable('gateway_replicas').ifExists().execute();
  await db.schema.dropTable('config_activations').ifExists().execute();
  await db.schema.dropTable('active_configurations').ifExists().execute();
}
