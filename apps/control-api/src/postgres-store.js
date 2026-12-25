import { BadGatewayError, ConflictError, DatabaseError, NotFoundError } from '@gateforge/contracts';
import { randomUUID } from 'node:crypto';

/**
 * Check whether a pg error corresponds to PostgreSQL unique constraint violation (23505).
 * @param {unknown} err
 * @returns {boolean}
 */
function isUniqueViolation(err) {
  if (err === null || typeof err !== 'object') {
    return false;
  }
  if ('code' in err && err.code === '23505') {
    return true;
  }
  if ('cause' in err && err.cause !== null && typeof err.cause === 'object') {
    return 'code' in err.cause && err.cause.code === '23505';
  }
  return false;
}

/**
 * @param {import('@gateforge/database').TenantRow} row
 * @returns {import('./store.js').TenantRecord}
 */
function mapTenant(row) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/**
 * @param {import('@gateforge/database').DraftRow} row
 * @returns {import('./store.js').DraftRecord}
 */
function mapDraft(row) {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    baseVersionId: row.base_version_id,
    revision: row.revision,
    status: row.status,
    payload: row.payload_jsonb,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/**
 * @param {import('@gateforge/database').ConfigVersionRow} row
 * @returns {import('./store.js').ConfigVersionRecord}
 */
function mapVersion(row) {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    version: row.version,
    digest: row.digest.trim(),
    state: row.state,
    payload: row.payload_jsonb,
    draftId: row.draft_id,
    publishedBy: row.published_by,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/**
 * @param {import('@gateforge/database').AuditEventRow} row
 * @returns {import('./store.js').AuditEventRecord}
 */
function mapAudit(row) {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    actorId: row.actor_id,
    action: row.action,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    correlationId: row.correlation_id,
    outcome: row.outcome,
    metadata: row.metadata_jsonb,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/**
 * Production PostgreSQL-backed control-plane store using Kysely transactions,
 * database-enforced optimistic concurrency (`WHERE revision = expectedRevision`),
 * and atomic audit-event persistence.
 * @param {import('@gateforge/database').GateForgeKysely} db
 */
export function createPostgresControlPlaneStore(db) {
  /**
   * Insert an audit record within the given db/transaction executor.
   * @param {import('@gateforge/database').GateForgeKysely | import('@gateforge/database').GateForgeTransaction} executor
   * @param {Omit<import('./store.js').AuditEventRecord, 'id' | 'createdAt'>} evt
   */
  async function insertAudit(executor, evt) {
    const id = `aud_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const row = await executor
      .insertInto('audit_events')
      .values({
        id,
        tenant_id: evt.tenantId,
        actor_id: evt.actorId,
        action: evt.action,
        resource_type: evt.resourceType,
        resource_id: evt.resourceId,
        correlation_id: evt.correlationId,
        outcome: evt.outcome,
        metadata_jsonb: evt.metadata,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return mapAudit(row);
  }

  return {
    /**
     * @param {{ name: string, slug: string, actorId: string, correlationId: string | null }} input
     */
    async createTenant({ name, slug, actorId, correlationId }) {
      try {
        return await db.transaction().execute(async (trx) => {
          const id = `tnt_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
          const row = await trx
            .insertInto('tenants')
            .values({ id, name, slug, status: 'ACTIVE' })
            .returningAll()
            .executeTakeFirstOrThrow();
          await insertAudit(trx, {
            tenantId: id,
            actorId,
            action: 'tenant.created',
            resourceType: 'tenant',
            resourceId: id,
            correlationId,
            outcome: 'SUCCESS',
            metadata: { slug },
          });
          return mapTenant(row);
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new ConflictError(`Tenant slug "${slug}" already exists.`);
        }
        throw new DatabaseError('Failed to create tenant.', err);
      }
    },

    /** @param {string} id */
    async getTenant(id) {
      const row = await db
        .selectFrom('tenants')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row ? mapTenant(row) : null;
    },

    /** @param {{ limit: number, offset: number }} page */
    async listTenants({ limit, offset }) {
      const [rows, countRow] = await Promise.all([
        db
          .selectFrom('tenants')
          .selectAll()
          .orderBy('created_at', 'desc')
          .limit(limit)
          .offset(offset)
          .execute(),
        db
          .selectFrom('tenants')
          .select((eb) => eb.fn.countAll().as('count'))
          .executeTakeFirst(),
      ]);
      return { items: rows.map(mapTenant), total: Number(countRow?.count ?? 0) };
    },

    /**
     * @param {{ id: string, name?: string, status?: 'ACTIVE' | 'SUSPENDED', actorId: string, correlationId: string | null, action: string }} input
     */
    async updateTenant({ id, name, status, actorId, correlationId, action }) {
      return db.transaction().execute(async (trx) => {
        /** @type {import('@gateforge/database').TenantUpdate} */
        const values = { updated_at: new Date() };
        if (name !== undefined) {
          values.name = name;
        }
        if (status !== undefined) {
          values.status = status;
        }
        const row = await trx
          .updateTable('tenants')
          .set(values)
          .where('id', '=', id)
          .returningAll()
          .executeTakeFirst();
        if (!row) {
          throw new NotFoundError(`Tenant "${id}" not found.`);
        }
        await insertAudit(trx, {
          tenantId: id,
          actorId,
          action,
          resourceType: 'tenant',
          resourceId: id,
          correlationId,
          outcome: 'SUCCESS',
          metadata: { status: row.status },
        });
        return mapTenant(row);
      });
    },

    /**
     * @param {{ tenantId: string, name: string, baseVersionId: string | null, payload: Record<string, unknown>, actorId: string, correlationId: string | null }} input
     */
    async createDraft({ tenantId, name, baseVersionId, payload, actorId, correlationId }) {
      return db.transaction().execute(async (trx) => {
        const id = `drf_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
        const row = await trx
          .insertInto('config_drafts')
          .values({
            id,
            tenant_id: tenantId,
            name,
            base_version_id: baseVersionId,
            revision: 1,
            status: 'DRAFT',
            payload_jsonb: payload,
            created_by: actorId,
            updated_by: actorId,
          })
          .returningAll()
          .executeTakeFirstOrThrow();
        await insertAudit(trx, {
          tenantId,
          actorId,
          action: 'draft.created',
          resourceType: 'config_draft',
          resourceId: id,
          correlationId,
          outcome: 'SUCCESS',
          metadata: { name },
        });
        return mapDraft(row);
      });
    },

    /** @param {string} id */
    async getDraft(id) {
      const row = await db
        .selectFrom('config_drafts')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row ? mapDraft(row) : null;
    },

    /** @param {{ tenantId: string, limit: number, offset: number }} input */
    async listDrafts({ tenantId, limit, offset }) {
      const [rows, countRow] = await Promise.all([
        db
          .selectFrom('config_drafts')
          .selectAll()
          .where('tenant_id', '=', tenantId)
          .orderBy('updated_at', 'desc')
          .limit(limit)
          .offset(offset)
          .execute(),
        db
          .selectFrom('config_drafts')
          .select((eb) => eb.fn.countAll().as('count'))
          .where('tenant_id', '=', tenantId)
          .executeTakeFirst(),
      ]);
      return { items: rows.map(mapDraft), total: Number(countRow?.count ?? 0) };
    },

    /**
     * Database-enforced optimistic concurrency update across replicas.
     * @param {{ id: string, tenantId: string, expectedRevision: number, name?: string, payload?: Record<string, unknown>, actorId: string, correlationId: string | null, action?: string }} input
     */
    async updateDraft({
      id,
      tenantId,
      expectedRevision,
      name,
      payload,
      actorId,
      correlationId,
      action = 'draft.updated',
    }) {
      return db.transaction().execute(async (trx) => {
        /** @type {import('@gateforge/database').DraftUpdate} */
        const values = {
          revision: expectedRevision + 1,
          updated_by: actorId,
          updated_at: new Date(),
        };
        if (name !== undefined) {
          values.name = name;
        }
        if (payload !== undefined) {
          values.payload_jsonb = payload;
        }

        const updated = await trx
          .updateTable('config_drafts')
          .set(values)
          .where('id', '=', id)
          .where('tenant_id', '=', tenantId)
          .where('revision', '=', expectedRevision)
          .returningAll()
          .executeTakeFirst();

        if (!updated) {
          const exists = await trx
            .selectFrom('config_drafts')
            .select(['id', 'revision'])
            .where('id', '=', id)
            .where('tenant_id', '=', tenantId)
            .executeTakeFirst();
          if (!exists) {
            throw new NotFoundError(`Draft "${id}" not found.`);
          }
          throw new ConflictError(
            `Draft revision conflict: expected ${expectedRevision}, current is ${exists.revision}.`,
          );
        }

        await insertAudit(trx, {
          tenantId,
          actorId,
          action,
          resourceType: 'config_draft',
          resourceId: id,
          correlationId,
          outcome: 'SUCCESS',
          metadata: { revision: updated.revision },
        });
        return mapDraft(updated);
      });
    },

    /**
     * Atomically publish an immutable configuration version + audit event inside one transaction.
     * Never auto-activates the published version.
     * @param {{ tenantId: string, draftId: string, expectedRevision: number, version: string, digest: string, payload: Record<string, unknown>, actorId: string, correlationId: string | null }} input
     */
    async publishVersion({
      tenantId,
      draftId,
      expectedRevision,
      version,
      digest,
      payload,
      actorId,
      correlationId,
    }) {
      try {
        return await db.transaction().execute(async (trx) => {
          const draft = await trx
            .selectFrom('config_drafts')
            .selectAll()
            .where('id', '=', draftId)
            .where('tenant_id', '=', tenantId)
            .executeTakeFirst();
          if (!draft) {
            throw new NotFoundError(`Draft "${draftId}" not found.`);
          }
          if (draft.revision !== expectedRevision) {
            throw new ConflictError(
              `Draft revision conflict: expected ${expectedRevision}, current is ${draft.revision}.`,
            );
          }

          const id = `cfg_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
          const row = await trx
            .insertInto('config_versions')
            .values({
              id,
              tenant_id: tenantId,
              version,
              digest,
              state: 'PUBLISHED',
              payload_jsonb: payload,
              draft_id: draftId,
              published_by: actorId,
            })
            .returningAll()
            .executeTakeFirstOrThrow();

          await insertAudit(trx, {
            tenantId,
            actorId,
            action: 'config.published',
            resourceType: 'config_version',
            resourceId: id,
            correlationId,
            outcome: 'SUCCESS',
            metadata: { version, digest },
          });
          return mapVersion(row);
        });
      } catch (err) {
        if (
          err instanceof NotFoundError ||
          err instanceof ConflictError ||
          err instanceof BadGatewayError
        ) {
          throw err;
        }
        if (isUniqueViolation(err)) {
          throw new ConflictError(`Configuration version "${version}" already exists for tenant.`);
        }
        throw new DatabaseError('Failed to publish configuration version.', err);
      }
    },

    /** @param {string} id */
    async getVersion(id) {
      const row = await db
        .selectFrom('config_versions')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row ? mapVersion(row) : null;
    },

    /** @param {{ tenantId: string, limit: number, offset: number }} input */
    async listVersions({ tenantId, limit, offset }) {
      const [rows, countRow] = await Promise.all([
        db
          .selectFrom('config_versions')
          .selectAll()
          .where('tenant_id', '=', tenantId)
          .orderBy('created_at', 'desc')
          .limit(limit)
          .offset(offset)
          .execute(),
        db
          .selectFrom('config_versions')
          .select((eb) => eb.fn.countAll().as('count'))
          .where('tenant_id', '=', tenantId)
          .executeTakeFirst(),
      ]);
      return { items: rows.map(mapVersion), total: Number(countRow?.count ?? 0) };
    },

    /** @param {Omit<import('./store.js').AuditEventRecord, 'id' | 'createdAt'>} evt */
    async recordAudit(evt) {
      return insertAudit(db, evt);
    },

    /** @param {{ tenantId: string | null, limit: number, offset: number }} input */
    async listAuditEvents({ tenantId, limit, offset }) {
      let query = db.selectFrom('audit_events').selectAll();
      let countQuery = db.selectFrom('audit_events').select((eb) => eb.fn.countAll().as('count'));
      if (tenantId) {
        query = query.where('tenant_id', '=', tenantId);
        countQuery = countQuery.where('tenant_id', '=', tenantId);
      }
      const [rows, countRow] = await Promise.all([
        query.orderBy('created_at', 'desc').limit(limit).offset(offset).execute(),
        countQuery.executeTakeFirst(),
      ]);
      return { items: rows.map(mapAudit), total: Number(countRow?.count ?? 0) };
    },

    /** @param {string} id */
    async getAuditEvent(id) {
      const row = await db
        .selectFrom('audit_events')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row ? mapAudit(row) : null;
    },
  };
}
