import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError } from '@gateforge/contracts';

/**
 * @typedef {object} TenantRecord
 * @property {string} id
 * @property {string} name
 * @property {string} slug
 * @property {'ACTIVE' | 'SUSPENDED'} status
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/**
 * @typedef {object} DraftRecord
 * @property {string} id
 * @property {string} tenantId
 * @property {string} name
 * @property {string | null} baseVersionId
 * @property {number} revision
 * @property {'DRAFT' | 'ARCHIVED'} status
 * @property {Record<string, unknown>} payload
 * @property {string} createdBy
 * @property {string} updatedBy
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/**
 * @typedef {object} ConfigVersionRecord
 * @property {string} id
 * @property {string} tenantId
 * @property {string} version
 * @property {string} digest
 * @property {'PUBLISHED' | 'SUPERSEDED'} state
 * @property {Record<string, unknown>} payload
 * @property {string | null} draftId
 * @property {string} publishedBy
 * @property {string} createdAt
 */

/**
 * @typedef {object} AuditEventRecord
 * @property {string} id
 * @property {string | null} tenantId
 * @property {string} actorId
 * @property {string} action
 * @property {string} resourceType
 * @property {string} resourceId
 * @property {string | null} correlationId
 * @property {'SUCCESS' | 'DENIED' | 'FAILURE'} outcome
 * @property {Record<string, unknown>} metadata
 * @property {string} createdAt
 */

/**
 * In-memory control-plane store implementing optimistic concurrency, immutable published versions,
 * and audit recording. Used for fast unit & HTTP contract tests without Docker.
 */
export function createInMemoryControlPlaneStore() {
  /** @type {Map<string, TenantRecord>} */
  const tenants = new Map();
  /** @type {Map<string, DraftRecord>} */
  const drafts = new Map();
  /** @type {Map<string, ConfigVersionRecord>} */
  const versions = new Map();
  /** @type {AuditEventRecord[]} */
  const audits = [];

  /**
   * @param {Omit<AuditEventRecord, 'id' | 'createdAt'>} evt
   */
  function pushAudit(evt) {
    /** @type {AuditEventRecord} */
    const record = {
      id: `aud_${randomUUID().replaceAll('-', '').slice(0, 16)}`,
      ...evt,
      createdAt: new Date().toISOString(),
    };
    audits.unshift(record);
    return record;
  }

  return {
    /**
     * @param {{ name: string, slug: string, actorId: string, correlationId: string | null }} input
     */
    async createTenant({ name, slug, actorId, correlationId }) {
      for (const existing of tenants.values()) {
        if (existing.slug === slug) {
          throw new ConflictError(`Tenant slug "${slug}" already exists.`);
        }
      }
      const now = new Date().toISOString();
      /** @type {TenantRecord} */
      const record = {
        id: `tnt_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
        name,
        slug,
        status: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
      };
      tenants.set(record.id, record);
      pushAudit({
        tenantId: record.id,
        actorId,
        action: 'tenant.created',
        resourceType: 'tenant',
        resourceId: record.id,
        correlationId,
        outcome: 'SUCCESS',
        metadata: { slug: record.slug },
      });
      return { ...record };
    },

    /** @param {string} id */
    async getTenant(id) {
      const found = tenants.get(id);
      return found ? { ...found } : null;
    },

    /** @param {{ limit: number, offset: number }} page */
    async listTenants({ limit, offset }) {
      const all = [...tenants.values()];
      return { items: all.slice(offset, offset + limit).map((t) => ({ ...t })), total: all.length };
    },

    /**
     * @param {{ id: string, name?: string, status?: 'ACTIVE' | 'SUSPENDED', actorId: string, correlationId: string | null, action: string }} input
     */
    async updateTenant({ id, name, status, actorId, correlationId, action }) {
      const existing = tenants.get(id);
      if (!existing) {
        throw new NotFoundError(`Tenant "${id}" not found.`);
      }
      /** @type {TenantRecord} */
      const updated = {
        ...existing,
        ...(name !== undefined ? { name } : {}),
        ...(status !== undefined ? { status } : {}),
        updatedAt: new Date().toISOString(),
      };
      tenants.set(id, updated);
      pushAudit({
        tenantId: id,
        actorId,
        action,
        resourceType: 'tenant',
        resourceId: id,
        correlationId,
        outcome: 'SUCCESS',
        metadata: { status: updated.status },
      });
      return { ...updated };
    },

    /**
     * @param {{ tenantId: string, name: string, baseVersionId: string | null, payload: Record<string, unknown>, actorId: string, correlationId: string | null }} input
     */
    async createDraft({ tenantId, name, baseVersionId, payload, actorId, correlationId }) {
      const now = new Date().toISOString();
      /** @type {DraftRecord} */
      const record = {
        id: `drf_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
        tenantId,
        name,
        baseVersionId,
        revision: 1,
        status: 'DRAFT',
        payload: structuredClone(payload),
        createdBy: actorId,
        updatedBy: actorId,
        createdAt: now,
        updatedAt: now,
      };
      drafts.set(record.id, record);
      pushAudit({
        tenantId,
        actorId,
        action: 'draft.created',
        resourceType: 'config_draft',
        resourceId: record.id,
        correlationId,
        outcome: 'SUCCESS',
        metadata: { name },
      });
      return structuredClone(record);
    },

    /** @param {string} id */
    async getDraft(id) {
      const found = drafts.get(id);
      return found ? structuredClone(found) : null;
    },

    /** @param {{ tenantId: string, limit: number, offset: number }} input */
    async listDrafts({ tenantId, limit, offset }) {
      const all = [...drafts.values()].filter((d) => d.tenantId === tenantId);
      return {
        items: all.slice(offset, offset + limit).map((d) => structuredClone(d)),
        total: all.length,
      };
    },

    /**
     * Optimistic concurrency update: rejects with 409 Conflict if expectedRevision does not match.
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
      const existing = drafts.get(id);
      if (!existing || existing.tenantId !== tenantId) {
        throw new NotFoundError(`Draft "${id}" not found.`);
      }
      if (existing.revision !== expectedRevision) {
        throw new ConflictError(
          `Draft revision conflict: expected ${expectedRevision}, current is ${existing.revision}.`,
        );
      }
      /** @type {DraftRecord} */
      const updated = {
        ...existing,
        ...(name !== undefined ? { name } : {}),
        ...(payload !== undefined ? { payload: structuredClone(payload) } : {}),
        revision: existing.revision + 1,
        updatedBy: actorId,
        updatedAt: new Date().toISOString(),
      };
      drafts.set(id, updated);
      pushAudit({
        tenantId,
        actorId,
        action,
        resourceType: 'config_draft',
        resourceId: id,
        correlationId,
        outcome: 'SUCCESS',
        metadata: { revision: updated.revision },
      });
      return structuredClone(updated);
    },

    /**
     * Publish an immutable configuration version atomically (never auto-activates).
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
      const draft = drafts.get(draftId);
      if (!draft || draft.tenantId !== tenantId) {
        throw new NotFoundError(`Draft "${draftId}" not found.`);
      }
      if (draft.revision !== expectedRevision) {
        throw new ConflictError(
          `Draft revision conflict: expected ${expectedRevision}, current is ${draft.revision}.`,
        );
      }
      for (const v of versions.values()) {
        if (v.tenantId === tenantId && v.version === version) {
          throw new ConflictError(`Configuration version "${version}" already exists for tenant.`);
        }
      }
      /** @type {ConfigVersionRecord} */
      const record = {
        id: `cfg_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
        tenantId,
        version,
        digest,
        state: 'PUBLISHED',
        payload: structuredClone(payload),
        draftId,
        publishedBy: actorId,
        createdAt: new Date().toISOString(),
      };
      versions.set(record.id, record);
      pushAudit({
        tenantId,
        actorId,
        action: 'config.published',
        resourceType: 'config_version',
        resourceId: record.id,
        correlationId,
        outcome: 'SUCCESS',
        metadata: { version, digest },
      });
      return structuredClone(record);
    },

    /** @param {string} id */
    async getVersion(id) {
      const found = versions.get(id);
      return found ? structuredClone(found) : null;
    },

    /** @param {{ tenantId: string, limit: number, offset: number }} input */
    async listVersions({ tenantId, limit, offset }) {
      const all = [...versions.values()].filter((v) => v.tenantId === tenantId);
      return {
        items: all.slice(offset, offset + limit).map((v) => structuredClone(v)),
        total: all.length,
      };
    },

    /** @param {Omit<AuditEventRecord, 'id' | 'createdAt'>} evt */
    async recordAudit(evt) {
      return pushAudit(evt);
    },

    /** @param {{ tenantId: string | null, limit: number, offset: number }} input */
    async listAuditEvents({ tenantId, limit, offset }) {
      const all = tenantId ? audits.filter((a) => a.tenantId === tenantId) : audits;
      return {
        items: all.slice(offset, offset + limit).map((a) => structuredClone(a)),
        total: all.length,
      };
    },

    /** @param {string} id */
    async getAuditEvent(id) {
      const found = audits.find((a) => a.id === id);
      return found ? structuredClone(found) : null;
    },
  };
}
