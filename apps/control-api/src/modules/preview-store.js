import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { ConflictError, NotFoundError } from '@gateforge/contracts';

/**
 * In-memory preview, fixture-suite, and approval store for unit/HTTP tests.
 */
export function createInMemoryPreviewStore() {
  /** @type {Map<string, any>} */
  const suites = new Map();
  /** @type {Map<string, any>} */
  const suiteVersions = new Map();
  /** @type {Map<string, any>} */
  const previewRuns = new Map();
  /** @type {Map<string, any[]>} */
  const previewFindings = new Map();
  /** @type {Map<string, any>} */
  const approvals = new Map();

  return {
    /**
     * @param {{ tenantId: string, name: string, description: string, payload: Record<string, unknown>, actorId: string }} input
     */
    async createFixtureSuite(input) {
      const now = new Date().toISOString();
      const record = {
        id: `fsuite_${randomUUID().slice(0, 12)}`,
        tenantId: input.tenantId,
        name: input.name,
        description: input.description,
        draftPayload: structuredClone(input.payload),
        revision: 1,
        createdBy: input.actorId,
        updatedBy: input.actorId,
        createdAt: now,
        updatedAt: now,
      };
      suites.set(record.id, record);
      return structuredClone(record);
    },

    /** @param {{ tenantId: string, limit: number, offset: number }} input */
    async listFixtureSuites(input) {
      const all = [...suites.values()].filter((s) => s.tenantId === input.tenantId);
      return {
        items: all.slice(input.offset, input.offset + input.limit).map((s) => structuredClone(s)),
        total: all.length,
      };
    },

    /** @param {string} id */
    async getFixtureSuite(id) {
      const s = suites.get(id);
      return s ? structuredClone(s) : null;
    },

    /**
     * @param {{ id: string, tenantId: string, expectedRevision: number, name?: string, description?: string, payload?: Record<string, unknown>, actorId: string }} input
     */
    async updateFixtureSuite(input) {
      const existing = suites.get(input.id);
      if (!existing || existing.tenantId !== input.tenantId) {
        throw new NotFoundError(`Fixture suite "${input.id}" not found.`);
      }
      if (existing.revision !== input.expectedRevision) {
        throw new ConflictError('Fixture suite revision conflict.');
      }
      const updated = {
        ...existing,
        name: input.name ?? existing.name,
        description: input.description ?? existing.description,
        draftPayload: input.payload ? structuredClone(input.payload) : existing.draftPayload,
        revision: existing.revision + 1,
        updatedBy: input.actorId,
        updatedAt: new Date().toISOString(),
      };
      suites.set(input.id, updated);
      return structuredClone(updated);
    },

    /**
     * @param {{ tenantId: string, suiteId: string, version: string, digest: string, payload: Record<string, unknown>, fixtureCount: number, actorId: string }} input
     */
    async publishFixtureSuiteVersion(input) {
      for (const existing of suiteVersions.values()) {
        if (existing.suiteId === input.suiteId && existing.version === input.version) {
          throw new ConflictError(`Fixture suite version "${input.version}" already exists.`);
        }
      }
      const record = {
        id: `fver_${randomUUID().slice(0, 12)}`,
        tenantId: input.tenantId,
        suiteId: input.suiteId,
        version: input.version,
        digest: input.digest,
        payload: structuredClone(input.payload),
        fixtureCount: input.fixtureCount,
        publishedBy: input.actorId,
        createdAt: new Date().toISOString(),
      };
      suiteVersions.set(record.id, record);
      return structuredClone(record);
    },

    /** @param {string} id */
    async getFixtureSuiteVersion(id) {
      const v = suiteVersions.get(id);
      return v ? structuredClone(v) : null;
    },

    /**
     * @param {{
     *   tenantId: string,
     *   baselineVersionId: string | null,
     *   baselineDigest: string | null,
     *   candidateVersionId: string,
     *   candidateDigest: string,
     *   fixtureSuiteVersionId: string,
     *   fixtureSuiteDigest: string,
     *   evaluatorVersion: string,
     *   blockingPolicyVersion: string,
     *   status: string,
     *   verdict: string | null,
     *   summary: Record<string, unknown>,
     *   findings: any[],
     *   reportDigest: string | null,
     *   requestedBy: string,
     *   expiresAt: string | null,
     * }} input
     */
    async createCompletedPreview(input) {
      const now = new Date().toISOString();
      const id = `prv_${randomUUID().slice(0, 12)}`;
      const run = {
        id,
        tenantId: input.tenantId,
        baselineVersionId: input.baselineVersionId,
        baselineDigest: input.baselineDigest,
        candidateVersionId: input.candidateVersionId,
        candidateDigest: input.candidateDigest,
        fixtureSuiteVersionId: input.fixtureSuiteVersionId,
        fixtureSuiteDigest: input.fixtureSuiteDigest,
        evaluatorVersion: input.evaluatorVersion,
        blockingPolicyVersion: input.blockingPolicyVersion,
        status: input.status,
        verdict: input.verdict,
        summary: structuredClone(input.summary),
        reportDigest: input.reportDigest,
        requestedBy: input.requestedBy,
        errorCode: null,
        createdAt: now,
        startedAt: now,
        completedAt: now,
        expiresAt: input.expiresAt,
      };
      previewRuns.set(id, run);
      previewFindings.set(
        id,
        input.findings.map((f) => ({
          id: `fnd_${randomUUID().slice(0, 12)}`,
          tenantId: input.tenantId,
          previewRunId: id,
          ...structuredClone(f),
        })),
      );
      return structuredClone(run);
    },

    /** @param {{ tenantId: string, limit: number, offset: number }} input */
    async listPreviewRuns(input) {
      const all = [...previewRuns.values()].filter((r) => r.tenantId === input.tenantId);
      return {
        items: all.slice(input.offset, input.offset + input.limit).map((r) => structuredClone(r)),
        total: all.length,
      };
    },

    /** @param {string} id */
    async getPreviewRun(id) {
      const r = previewRuns.get(id);
      return r ? structuredClone(r) : null;
    },

    /** @param {string} previewRunId */
    async listPreviewFindings(previewRunId) {
      return (previewFindings.get(previewRunId) ?? []).map((f) => structuredClone(f));
    },

    /** @param {{ id: string, tenantId: string }} input */
    async cancelPreviewRun(input) {
      const run = previewRuns.get(input.id);
      if (!run || run.tenantId !== input.tenantId) {
        throw new NotFoundError(`Preview run "${input.id}" not found.`);
      }
      if (run.status === 'COMPLETED' || run.status === 'FAILED' || run.status === 'CANCELLED') {
        throw new ConflictError(`Preview run "${input.id}" is already ${run.status}.`);
      }
      run.status = 'CANCELLED';
      run.completedAt = new Date().toISOString();
      return structuredClone(run);
    },

    /**
     * @param {{
     *   tenantId: string,
     *   previewRunId: string,
     *   candidateVersionId: string,
     *   candidateDigest: string,
     *   evidenceDigest: string,
     *   decision: 'APPROVED' | 'REJECTED',
     *   reason: string,
     *   decidedBy: string,
     *   expiresAt: string | null,
     * }} input
     */
    async recordApproval(input) {
      const record = {
        id: `apr_${randomUUID().slice(0, 12)}`,
        tenantId: input.tenantId,
        previewRunId: input.previewRunId,
        candidateVersionId: input.candidateVersionId,
        candidateDigest: input.candidateDigest,
        evidenceDigest: input.evidenceDigest,
        decision: input.decision,
        reason: input.reason,
        decidedBy: input.decidedBy,
        createdAt: new Date().toISOString(),
        expiresAt: input.expiresAt,
        revokedAt: null,
      };
      approvals.set(record.id, record);
      return structuredClone(record);
    },

    /** @param {{ tenantId: string, candidateVersionId: string }} input */
    async getLatestPreviewForCandidate(input) {
      const matches = [...previewRuns.values()]
        .filter(
          (r) => r.tenantId === input.tenantId && r.candidateVersionId === input.candidateVersionId,
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return matches[0] ? structuredClone(matches[0]) : null;
    },

    /** @param {{ tenantId: string, previewRunId: string }} input */
    async getLatestApprovalForPreview(input) {
      const matches = [...approvals.values()]
        .filter((a) => a.tenantId === input.tenantId && a.previewRunId === input.previewRunId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return matches[0] ? structuredClone(matches[0]) : null;
    },
  };
}

/**
 * Production PostgreSQL-backed preview, fixture-suite, and approval store.
 * Uses explicit `sql\`${JSON.stringify(...)}::jsonb\`` serialization (Phase 6.2 fix)
 * and Kysely transactions for atomic finalization.
 * @param {import('@gateforge/database').GateForgeKysely} db
 */
export function createPostgresPreviewStore(db) {
  /** @param {any} row */
  const mapSuite = (row) => ({
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    description: row.description,
    draftPayload: row.draft_payload_jsonb,
    revision: row.revision,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  });

  /** @param {any} row */
  const mapSuiteVersion = (row) => ({
    id: row.id,
    tenantId: row.tenant_id,
    suiteId: row.suite_id,
    version: row.version,
    digest: row.digest.trim(),
    payload: row.payload_jsonb,
    fixtureCount: row.fixture_count,
    publishedBy: row.published_by,
    createdAt: new Date(row.created_at).toISOString(),
  });

  /** @param {any} row */
  const mapRun = (row) => ({
    id: row.id,
    tenantId: row.tenant_id,
    baselineVersionId: row.baseline_version_id ?? null,
    baselineDigest: row.baseline_digest ? row.baseline_digest.trim() : null,
    candidateVersionId: row.candidate_version_id,
    candidateDigest: row.candidate_digest.trim(),
    fixtureSuiteVersionId: row.fixture_suite_version_id,
    fixtureSuiteDigest: row.fixture_suite_digest.trim(),
    evaluatorVersion: row.evaluator_version,
    blockingPolicyVersion: row.blocking_policy_version,
    status: row.status,
    verdict: row.verdict ?? null,
    summary: row.summary_jsonb,
    reportDigest: row.report_digest ? row.report_digest.trim() : null,
    requestedBy: row.requested_by,
    errorCode: row.error_code ?? null,
    createdAt: new Date(row.created_at).toISOString(),
    startedAt: row.started_at ? new Date(row.started_at).toISOString() : null,
    completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
  });

  /** @param {any} row */
  const mapApproval = (row) => ({
    id: row.id,
    tenantId: row.tenant_id,
    previewRunId: row.preview_run_id,
    candidateVersionId: row.candidate_version_id,
    candidateDigest: row.candidate_digest.trim(),
    evidenceDigest: row.evidence_digest.trim(),
    decision: row.decision,
    reason: row.reason,
    decidedBy: row.decided_by,
    createdAt: new Date(row.created_at).toISOString(),
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
  });

  return {
    /** @param {{ tenantId: string, name: string, description: string, payload: Record<string, unknown>, actorId: string }} input */
    async createFixtureSuite(input) {
      const id = `fsuite_${randomUUID().slice(0, 12)}`;
      const now = new Date();
      const row = await db
        .insertInto('fixture_suites')
        .values({
          id,
          tenant_id: input.tenantId,
          name: input.name,
          description: input.description,
          draft_payload_jsonb: sql`${JSON.stringify(input.payload)}::jsonb`,
          revision: 1,
          created_by: input.actorId,
          updated_by: input.actorId,
          created_at: now,
          updated_at: now,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return mapSuite(row);
    },

    /** @param {{ tenantId: string, limit: number, offset: number }} input */
    async listFixtureSuites(input) {
      const rows = await db
        .selectFrom('fixture_suites')
        .selectAll()
        .where('tenant_id', '=', input.tenantId)
        .orderBy('updated_at', 'desc')
        .limit(input.limit)
        .offset(input.offset)
        .execute();
      const countRow = await db
        .selectFrom('fixture_suites')
        .select((eb) => eb.fn.countAll().as('total'))
        .where('tenant_id', '=', input.tenantId)
        .executeTakeFirst();
      return { items: rows.map(mapSuite), total: Number(countRow?.total ?? 0) };
    },

    /** @param {string} id */
    async getFixtureSuite(id) {
      const row = await db
        .selectFrom('fixture_suites')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row ? mapSuite(row) : null;
    },

    /** @param {{ id: string, tenantId: string, expectedRevision: number, name?: string, description?: string, payload?: Record<string, unknown>, actorId: string }} input */
    async updateFixtureSuite(input) {
      const existing = await db
        .selectFrom('fixture_suites')
        .selectAll()
        .where('id', '=', input.id)
        .where('tenant_id', '=', input.tenantId)
        .executeTakeFirst();
      if (!existing) {
        throw new NotFoundError(`Fixture suite "${input.id}" not found.`);
      }
      const nextPayload = input.payload ?? existing.draft_payload_jsonb;
      const updated = await db
        .updateTable('fixture_suites')
        .set({
          name: input.name ?? existing.name,
          description: input.description ?? existing.description,
          draft_payload_jsonb: sql`${JSON.stringify(nextPayload)}::jsonb`,
          revision: input.expectedRevision + 1,
          updated_by: input.actorId,
          updated_at: new Date(),
        })
        .where('id', '=', input.id)
        .where('tenant_id', '=', input.tenantId)
        .where('revision', '=', input.expectedRevision)
        .returningAll()
        .executeTakeFirst();
      if (!updated) {
        throw new ConflictError('Fixture suite revision conflict.');
      }
      return mapSuite(updated);
    },

    /** @param {{ tenantId: string, suiteId: string, version: string, digest: string, payload: Record<string, unknown>, fixtureCount: number, actorId: string }} input */
    async publishFixtureSuiteVersion(input) {
      const id = `fver_${randomUUID().slice(0, 12)}`;
      try {
        const row = await db
          .insertInto('fixture_suite_versions')
          .values({
            id,
            tenant_id: input.tenantId,
            suite_id: input.suiteId,
            version: input.version,
            digest: input.digest,
            payload_jsonb: sql`${JSON.stringify(input.payload)}::jsonb`,
            fixture_count: input.fixtureCount,
            published_by: input.actorId,
          })
          .returningAll()
          .executeTakeFirstOrThrow();
        return mapSuiteVersion(row);
      } catch (err) {
        if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
          throw new ConflictError(`Fixture suite version "${input.version}" already exists.`);
        }
        throw err;
      }
    },

    /** @param {string} id */
    async getFixtureSuiteVersion(id) {
      const row = await db
        .selectFrom('fixture_suite_versions')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row ? mapSuiteVersion(row) : null;
    },

    /**
     * Atomically persist a completed preview run and all of its findings in one transaction.
     * @param {{
     *   tenantId: string,
     *   baselineVersionId: string | null,
     *   baselineDigest: string | null,
     *   candidateVersionId: string,
     *   candidateDigest: string,
     *   fixtureSuiteVersionId: string,
     *   fixtureSuiteDigest: string,
     *   evaluatorVersion: string,
     *   blockingPolicyVersion: string,
     *   status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED',
     *   verdict: 'BLOCKED' | 'REQUIRES_REVIEW' | 'ELIGIBLE' | 'INCONCLUSIVE' | null,
     *   summary: Record<string, unknown>,
     *   findings: any[],
     *   reportDigest: string | null,
     *   requestedBy: string,
     *   expiresAt: string | null,
     * }} input
     */
    async createCompletedPreview(input) {
      return db.transaction().execute(async (trx) => {
        const id = `prv_${randomUUID().slice(0, 12)}`;
        const now = new Date();
        const run = await trx
          .insertInto('preview_runs')
          .values({
            id,
            tenant_id: input.tenantId,
            baseline_version_id: input.baselineVersionId,
            baseline_digest: input.baselineDigest,
            candidate_version_id: input.candidateVersionId,
            candidate_digest: input.candidateDigest,
            fixture_suite_version_id: input.fixtureSuiteVersionId,
            fixture_suite_digest: input.fixtureSuiteDigest,
            evaluator_version: input.evaluatorVersion,
            blocking_policy_version: input.blockingPolicyVersion,
            status: input.status,
            verdict: input.verdict,
            summary_jsonb: sql`${JSON.stringify(input.summary)}::jsonb`,
            report_digest: input.reportDigest,
            requested_by: input.requestedBy,
            error_code: null,
            started_at: now,
            completed_at: now,
            expires_at: input.expiresAt ? new Date(input.expiresAt) : null,
          })
          .returningAll()
          .executeTakeFirstOrThrow();

        if (input.findings.length > 0) {
          await trx
            .insertInto('preview_findings')
            .values(
              input.findings.map((f) => ({
                id: `fnd_${randomUUID().slice(0, 12)}`,
                tenant_id: input.tenantId,
                preview_run_id: id,
                code: f.code,
                severity: f.severity,
                blocking: Boolean(f.blocking),
                route_id: f.routeId ?? null,
                fixture_id: f.fixtureId ?? null,
                scope: f.scope,
                finding_jsonb: sql`${JSON.stringify(f)}::jsonb`,
              })),
            )
            .execute();
        }
        return mapRun(run);
      });
    },

    /** @param {{ tenantId: string, limit: number, offset: number }} input */
    async listPreviewRuns(input) {
      const rows = await db
        .selectFrom('preview_runs')
        .selectAll()
        .where('tenant_id', '=', input.tenantId)
        .orderBy('created_at', 'desc')
        .limit(input.limit)
        .offset(input.offset)
        .execute();
      const countRow = await db
        .selectFrom('preview_runs')
        .select((eb) => eb.fn.countAll().as('total'))
        .where('tenant_id', '=', input.tenantId)
        .executeTakeFirst();
      return { items: rows.map(mapRun), total: Number(countRow?.total ?? 0) };
    },

    /** @param {string} id */
    async getPreviewRun(id) {
      const row = await db
        .selectFrom('preview_runs')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row ? mapRun(row) : null;
    },

    /** @param {string} previewRunId */
    async listPreviewFindings(previewRunId) {
      const rows = await db
        .selectFrom('preview_findings')
        .selectAll()
        .where('preview_run_id', '=', previewRunId)
        .orderBy('created_at', 'asc')
        .execute();
      return rows.map((r) => ({
        id: r.id,
        tenantId: r.tenant_id,
        previewRunId: r.preview_run_id,
        ...r.finding_jsonb,
      }));
    },

    /** @param {{ id: string, tenantId: string }} input */
    async cancelPreviewRun(input) {
      const existing = await db
        .selectFrom('preview_runs')
        .selectAll()
        .where('id', '=', input.id)
        .where('tenant_id', '=', input.tenantId)
        .executeTakeFirst();
      if (!existing) {
        throw new NotFoundError(`Preview run "${input.id}" not found.`);
      }
      if (
        existing.status === 'COMPLETED' ||
        existing.status === 'FAILED' ||
        existing.status === 'CANCELLED'
      ) {
        throw new ConflictError(`Preview run "${input.id}" is already ${existing.status}.`);
      }
      const updated = await db
        .updateTable('preview_runs')
        .set({ status: 'CANCELLED', completed_at: new Date() })
        .where('id', '=', input.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return mapRun(updated);
    },

    /**
     * @param {{
     *   tenantId: string,
     *   previewRunId: string,
     *   candidateVersionId: string,
     *   candidateDigest: string,
     *   evidenceDigest: string,
     *   decision: 'APPROVED' | 'REJECTED',
     *   reason: string,
     *   decidedBy: string,
     *   expiresAt: string | null,
     * }} input
     */
    async recordApproval(input) {
      const row = await db
        .insertInto('config_approvals')
        .values({
          id: `apr_${randomUUID().slice(0, 12)}`,
          tenant_id: input.tenantId,
          preview_run_id: input.previewRunId,
          candidate_version_id: input.candidateVersionId,
          candidate_digest: input.candidateDigest,
          evidence_digest: input.evidenceDigest,
          decision: input.decision,
          reason: input.reason,
          decided_by: input.decidedBy,
          expires_at: input.expiresAt ? new Date(input.expiresAt) : null,
          revoked_at: null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return mapApproval(row);
    },

    /** @param {{ tenantId: string, candidateVersionId: string }} input */
    async getLatestPreviewForCandidate(input) {
      const row = await db
        .selectFrom('preview_runs')
        .selectAll()
        .where('tenant_id', '=', input.tenantId)
        .where('candidate_version_id', '=', input.candidateVersionId)
        .orderBy('created_at', 'desc')
        .executeTakeFirst();
      return row ? mapRun(row) : null;
    },

    /** @param {{ tenantId: string, previewRunId: string }} input */
    async getLatestApprovalForPreview(input) {
      const row = await db
        .selectFrom('config_approvals')
        .selectAll()
        .where('tenant_id', '=', input.tenantId)
        .where('preview_run_id', '=', input.previewRunId)
        .orderBy('created_at', 'desc')
        .executeTakeFirst();
      return row ? mapApproval(row) : null;
    },
  };
}
