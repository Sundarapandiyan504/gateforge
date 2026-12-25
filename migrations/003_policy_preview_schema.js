/**
 * Phase 7 Policy Impact Preview schema migration (native ESM JS, zero transpilation).
 * Adds immutable fixture suite versions, preview runs, preview findings, and
 * evidence-bound configuration approvals.
 * @param {import('@gateforge/database').MigrationDatabase} db
 */
export async function up(db) {
  await db.schema
    .createTable('fixture_suites')
    .ifNotExists()
    .addColumn('id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('tenant_id', 'varchar(64)', (col) =>
      col.notNull().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('name', 'varchar(128)', (col) => col.notNull())
    .addColumn('description', 'varchar(512)', (col) => col.notNull().defaultTo(''))
    .addColumn('draft_payload_jsonb', 'jsonb', (col) => col.notNull())
    .addColumn('revision', 'integer', (col) => col.notNull().defaultTo(1))
    .addColumn('created_by', 'varchar(64)', (col) => col.notNull())
    .addColumn('updated_by', 'varchar(64)', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .execute();

  await db.schema
    .createIndex('idx_fixture_suites_tenant_updated')
    .ifNotExists()
    .on('fixture_suites')
    .columns(['tenant_id', 'updated_at'])
    .execute();

  await db.schema
    .createTable('fixture_suite_versions')
    .ifNotExists()
    .addColumn('id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('tenant_id', 'varchar(64)', (col) =>
      col.notNull().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('suite_id', 'varchar(64)', (col) =>
      col.notNull().references('fixture_suites.id').onDelete('restrict'),
    )
    .addColumn('version', 'varchar(64)', (col) => col.notNull())
    .addColumn('digest', 'char(64)', (col) => col.notNull())
    .addColumn('payload_jsonb', 'jsonb', (col) => col.notNull())
    .addColumn('fixture_count', 'integer', (col) => col.notNull())
    .addColumn('published_by', 'varchar(64)', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .addUniqueConstraint('uq_fixture_suite_versions_suite_version', ['suite_id', 'version'])
    .execute();

  await db.schema
    .createTable('preview_runs')
    .ifNotExists()
    .addColumn('id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('tenant_id', 'varchar(64)', (col) =>
      col.notNull().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('baseline_version_id', 'varchar(64)')
    .addColumn('baseline_digest', 'char(64)')
    .addColumn('candidate_version_id', 'varchar(64)', (col) =>
      col.notNull().references('config_versions.id').onDelete('restrict'),
    )
    .addColumn('candidate_digest', 'char(64)', (col) => col.notNull())
    .addColumn('fixture_suite_version_id', 'varchar(64)', (col) =>
      col.notNull().references('fixture_suite_versions.id').onDelete('restrict'),
    )
    .addColumn('fixture_suite_digest', 'char(64)', (col) => col.notNull())
    .addColumn('evaluator_version', 'varchar(32)', (col) => col.notNull())
    .addColumn('blocking_policy_version', 'varchar(32)', (col) => col.notNull())
    .addColumn('status', 'varchar(24)', (col) => col.notNull().defaultTo('PENDING'))
    .addColumn('verdict', 'varchar(24)')
    .addColumn('summary_jsonb', 'jsonb', (col) => col.notNull())
    .addColumn('report_digest', 'char(64)')
    .addColumn('requested_by', 'varchar(64)', (col) => col.notNull())
    .addColumn('error_code', 'varchar(64)')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .addColumn('started_at', 'timestamptz')
    .addColumn('completed_at', 'timestamptz')
    .addColumn('expires_at', 'timestamptz')
    .execute();

  await db.schema
    .createIndex('idx_preview_runs_tenant_candidate')
    .ifNotExists()
    .on('preview_runs')
    .columns(['tenant_id', 'candidate_version_id', 'created_at'])
    .execute();

  await db.schema
    .createTable('preview_findings')
    .ifNotExists()
    .addColumn('id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('tenant_id', 'varchar(64)', (col) =>
      col.notNull().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('preview_run_id', 'varchar(64)', (col) =>
      col.notNull().references('preview_runs.id').onDelete('restrict'),
    )
    .addColumn('code', 'varchar(64)', (col) => col.notNull())
    .addColumn('severity', 'varchar(16)', (col) => col.notNull())
    .addColumn('blocking', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('route_id', 'varchar(128)')
    .addColumn('fixture_id', 'varchar(128)')
    .addColumn('scope', 'varchar(256)', (col) => col.notNull())
    .addColumn('finding_jsonb', 'jsonb', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .execute();

  await db.schema
    .createIndex('idx_preview_findings_run')
    .ifNotExists()
    .on('preview_findings')
    .columns(['preview_run_id', 'severity'])
    .execute();

  await db.schema
    .createTable('config_approvals')
    .ifNotExists()
    .addColumn('id', 'varchar(64)', (col) => col.primaryKey())
    .addColumn('tenant_id', 'varchar(64)', (col) =>
      col.notNull().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('preview_run_id', 'varchar(64)', (col) =>
      col.notNull().references('preview_runs.id').onDelete('restrict'),
    )
    .addColumn('candidate_version_id', 'varchar(64)', (col) =>
      col.notNull().references('config_versions.id').onDelete('restrict'),
    )
    .addColumn('candidate_digest', 'char(64)', (col) => col.notNull())
    .addColumn('evidence_digest', 'char(64)', (col) => col.notNull())
    .addColumn('decision', 'varchar(16)', (col) => col.notNull())
    .addColumn('reason', 'varchar(512)', (col) => col.notNull().defaultTo(''))
    .addColumn('decided_by', 'varchar(64)', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo('now()'))
    .addColumn('expires_at', 'timestamptz')
    .addColumn('revoked_at', 'timestamptz')
    .execute();

  await db.schema
    .createIndex('idx_config_approvals_candidate')
    .ifNotExists()
    .on('config_approvals')
    .columns(['tenant_id', 'candidate_version_id', 'created_at'])
    .execute();
}

/**
 * @param {import('@gateforge/database').MigrationDatabase} db
 */
export async function down(db) {
  await db.schema.dropTable('config_approvals').ifExists().execute();
  await db.schema.dropTable('preview_findings').ifExists().execute();
  await db.schema.dropTable('preview_runs').ifExists().execute();
  await db.schema.dropTable('fixture_suite_versions').ifExists().execute();
  await db.schema.dropTable('fixture_suites').ifExists().execute();
}
