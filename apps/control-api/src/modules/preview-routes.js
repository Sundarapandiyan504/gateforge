import { routeAuthPolicySchema } from '@gateforge/authentication';
import { z } from 'zod';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  computeCanonicalDigest,
} from '@gateforge/contracts';
import { getCorrelationId } from '@gateforge/observability';
import {
  BLOCKING_POLICY_VERSION,
  EVALUATOR_VERSION,
  Verdict,
  compilePolicySnapshot,
  evaluateActivationEligibility,
  fixtureSuiteSchema,
  runPolicyImpactPreview,
  validateFixtureSuite,
} from '@gateforge/policy-core';
import { AdminPermission, requireAdminPermission } from '../admin-auth.js';

const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

const createSuiteSchema = z
  .object({
    tenantId: z.string().min(1).max(64),
    name: z.string().min(1).max(128),
    description: z.string().max(512).default(''),
    payload: fixtureSuiteSchema,
  })
  .strict();

const updateSuiteSchema = z
  .object({
    tenantId: z.string().min(1).max(64),
    expectedRevision: z.number().int().min(1),
    name: z.string().min(1).max(128).optional(),
    description: z.string().max(512).optional(),
    payload: fixtureSuiteSchema.optional(),
  })
  .strict();

const publishSuiteSchema = z
  .object({
    tenantId: z.string().min(1).max(64),
    version: z.string().min(1).max(64),
  })
  .strict();

const createPreviewSchema = z
  .object({
    tenantId: z.string().min(1).max(64),
    baselineVersionId: z.string().min(1).max(64).nullable().optional(),
    candidateVersionId: z.string().min(1).max(64),
    fixtureSuiteVersionId: z.string().min(1).max(64),
    sensitiveRoutePaths: z.array(z.string().min(1)).default([]),
    baselineAuthPolicies: z.record(z.string(), routeAuthPolicySchema).optional(),
    candidateAuthPolicies: z.record(z.string(), routeAuthPolicySchema).optional(),
    ttlSeconds: z
      .number()
      .int()
      .min(60)
      .max(7 * 86_400)
      .default(86_400),
  })
  .strict();

const decisionSchema = z
  .object({
    tenantId: z.string().min(1).max(64),
    reason: z.string().min(1).max(512).default('Reviewed'),
    ttlSeconds: z
      .number()
      .int()
      .min(60)
      .max(7 * 86_400)
      .default(86_400),
  })
  .strict();

/**
 * @template {z.ZodTypeAny} T
 * @param {T} schema
 * @param {unknown} raw
 * @returns {z.infer<T>}
 */
function parseBody(schema, raw) {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new ValidationError(
      'Invalid request payload.',
      result.error.issues.map((i) => ({
        path: i.path.join('.') || 'body',
        message: i.message,
      })),
    );
  }
  return result.data;
}

/**
 * Register all 14 Phase 7 Policy Impact Preview, fixture-suite, and approval routes.
 * @param {object} options
 * @param {import('fastify').FastifyInstance} options.app
 * @param {ReturnType<typeof import('../store.js').createInMemoryControlPlaneStore>} options.store
 * @param {ReturnType<typeof import('./preview-store.js').createInMemoryPreviewStore> | ReturnType<typeof import('./preview-store.js').createPostgresPreviewStore>} options.previewStore
 * @param {(request: import('fastify').FastifyRequest) => Promise<import('../admin-auth.js').AdminIdentity | null>} options.authenticateAdmin
 */
export function registerPreviewRoutes({ app, store, previewStore, authenticateAdmin }) {
  // --- Fixture Suites ---
  app.post('/v1/fixture-suites', async (request, reply) => {
    const body = parseBody(createSuiteSchema, request.body);
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.FIXTURE_WRITE,
      body.tenantId,
    );
    const check = validateFixtureSuite(body.payload, { requireSecurityCoverage: false });
    if (!check.valid || !check.suite) {
      throw new ValidationError(check.errors.join(' '));
    }
    const suite = await previewStore.createFixtureSuite({
      tenantId: body.tenantId,
      name: body.name,
      description: body.description,
      payload: /** @type {Record<string, unknown>} */ (check.suite),
      actorId: admin.adminId,
    });
    await store.recordAudit({
      tenantId: body.tenantId,
      actorId: admin.adminId,
      action: 'fixture_suite.created',
      resourceType: 'fixture_suite',
      resourceId: suite.id,
      correlationId: getCorrelationId(request),
      outcome: 'SUCCESS',
      metadata: { name: suite.name },
    });
    return reply.code(201).send(suite);
  });

  app.get('/v1/fixture-suites', async (request) => {
    const query = /** @type {{ tenantId?: string }} */ (request.query ?? {});
    if (!query.tenantId) {
      throw new ValidationError('Query parameter "tenantId" is required.');
    }
    requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.FIXTURE_READ,
      query.tenantId,
    );
    const page = parseBody(paginationSchema, request.query ?? {});
    return previewStore.listFixtureSuites({ tenantId: query.tenantId, ...page });
  });

  app.get('/v1/fixture-suites/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const suite = await previewStore.getFixtureSuite(id);
    if (!suite) {
      throw new NotFoundError(`Fixture suite "${id}" not found.`);
    }
    requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.FIXTURE_READ,
      suite.tenantId,
    );
    return suite;
  });

  app.patch('/v1/fixture-suites/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const body = parseBody(updateSuiteSchema, request.body);
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.FIXTURE_WRITE,
      body.tenantId,
    );
    return previewStore.updateFixtureSuite({
      id,
      tenantId: body.tenantId,
      expectedRevision: body.expectedRevision,
      name: body.name,
      description: body.description,
      payload: body.payload ? /** @type {Record<string, unknown>} */ (body.payload) : undefined,
      actorId: admin.adminId,
    });
  });

  app.post('/v1/fixture-suites/:id/versions', async (request, reply) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const body = parseBody(publishSuiteSchema, request.body);
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.FIXTURE_WRITE,
      body.tenantId,
    );
    const suite = await previewStore.getFixtureSuite(id);
    if (!suite || suite.tenantId !== body.tenantId) {
      throw new NotFoundError(`Fixture suite "${id}" not found.`);
    }
    const check = validateFixtureSuite(suite.draftPayload, { requireSecurityCoverage: false });
    if (!check.valid || !check.suite) {
      throw new ValidationError(check.errors.join(' '));
    }
    const digest = computeCanonicalDigest(check.suite);
    const version = await previewStore.publishFixtureSuiteVersion({
      tenantId: body.tenantId,
      suiteId: id,
      version: body.version,
      digest,
      payload: /** @type {Record<string, unknown>} */ (check.suite),
      fixtureCount: check.suite.fixtures.length,
      actorId: admin.adminId,
    });
    await store.recordAudit({
      tenantId: body.tenantId,
      actorId: admin.adminId,
      action: 'fixture_suite.published',
      resourceType: 'fixture_suite_version',
      resourceId: version.id,
      correlationId: getCorrelationId(request),
      outcome: 'SUCCESS',
      metadata: { suiteId: id, version: body.version, digest },
    });
    return reply.code(201).send(version);
  });

  // --- Preview Runs ---
  app.post('/v1/previews', async (request, reply) => {
    const body = parseBody(createPreviewSchema, request.body);
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.PREVIEW_RUN,
      body.tenantId,
    );
    const candidate = await store.getVersion(body.candidateVersionId);
    if (!candidate || candidate.tenantId !== body.tenantId) {
      throw new NotFoundError(`Candidate version "${body.candidateVersionId}" not found.`);
    }
    const baseline = body.baselineVersionId ? await store.getVersion(body.baselineVersionId) : null;
    if (body.baselineVersionId && (!baseline || baseline.tenantId !== body.tenantId)) {
      throw new NotFoundError(`Baseline version "${body.baselineVersionId}" not found.`);
    }
    const fixtureVersion = await previewStore.getFixtureSuiteVersion(body.fixtureSuiteVersionId);
    if (!fixtureVersion || fixtureVersion.tenantId !== body.tenantId) {
      throw new NotFoundError(`Fixture suite version "${body.fixtureSuiteVersionId}" not found.`);
    }

    const result = runPolicyImpactPreview({
      tenantId: body.tenantId,
      baselineVersionId: baseline?.id ?? null,
      baselineDigest: baseline?.digest ?? null,
      baselineSnapshot: baseline ? compilePolicySnapshot(baseline.payload) : null,
      baselineAuthPolicies: body.baselineAuthPolicies ?? {},
      candidateVersionId: candidate.id,
      candidateDigest: candidate.digest,
      candidateSnapshot: compilePolicySnapshot(candidate.payload),
      candidateAuthPolicies: body.candidateAuthPolicies ?? {},
      fixtureSuiteVersionId: fixtureVersion.id,
      fixtureSuiteDigest: fixtureVersion.digest,
      fixtureSuite: fixtureVersion.payload,
      sensitiveRoutePaths: body.sensitiveRoutePaths,
    });

    const expiresAt = new Date(Date.now() + body.ttlSeconds * 1000).toISOString();
    const run = await previewStore.createCompletedPreview({
      tenantId: body.tenantId,
      baselineVersionId: baseline?.id ?? null,
      baselineDigest: baseline?.digest ?? null,
      candidateVersionId: candidate.id,
      candidateDigest: candidate.digest,
      fixtureSuiteVersionId: fixtureVersion.id,
      fixtureSuiteDigest: fixtureVersion.digest,
      evaluatorVersion: result.evaluatorVersion,
      blockingPolicyVersion: result.blockingPolicyVersion,
      status: result.status,
      verdict: result.verdict,
      summary: result.summary,
      findings: result.findings,
      reportDigest: result.evidenceDigest,
      requestedBy: admin.adminId,
      expiresAt,
    });

    await store.recordAudit({
      tenantId: body.tenantId,
      actorId: admin.adminId,
      action: 'preview.completed',
      resourceType: 'preview_run',
      resourceId: run.id,
      correlationId: getCorrelationId(request),
      outcome: 'SUCCESS',
      metadata: {
        verdict: run.verdict,
        evidenceDigest: run.reportDigest,
        candidateVersionId: candidate.id,
      },
    });
    return reply.code(201).send(run);
  });

  app.get('/v1/previews', async (request) => {
    const query = /** @type {{ tenantId?: string }} */ (request.query ?? {});
    if (!query.tenantId) {
      throw new ValidationError('Query parameter "tenantId" is required.');
    }
    requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.PREVIEW_READ,
      query.tenantId,
    );
    const page = parseBody(paginationSchema, request.query ?? {});
    return previewStore.listPreviewRuns({ tenantId: query.tenantId, ...page });
  });

  app.get('/v1/previews/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const run = await previewStore.getPreviewRun(id);
    if (!run) {
      throw new NotFoundError(`Preview run "${id}" not found.`);
    }
    requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.PREVIEW_READ,
      run.tenantId,
    );
    return run;
  });

  app.get('/v1/previews/:id/report', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const run = await previewStore.getPreviewRun(id);
    if (!run) {
      throw new NotFoundError(`Preview run "${id}" not found.`);
    }
    requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.PREVIEW_READ,
      run.tenantId,
    );
    const findings = await previewStore.listPreviewFindings(id);
    return {
      status: run.status,
      verdict: run.verdict,
      summary: run.summary,
      findings,
      evidenceDigest: run.reportDigest,
      activationEligible: run.verdict === Verdict.ELIGIBLE,
    };
  });

  app.get('/v1/previews/:id/findings', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const run = await previewStore.getPreviewRun(id);
    if (!run) {
      throw new NotFoundError(`Preview run "${id}" not found.`);
    }
    requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.PREVIEW_READ,
      run.tenantId,
    );
    const items = await previewStore.listPreviewFindings(id);
    return { previewRunId: id, items, total: items.length };
  });

  app.post('/v1/previews/:id/cancel', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const body = parseBody(
      z.object({ tenantId: z.string().min(1).max(64) }).strict(),
      request.body,
    );
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.PREVIEW_RUN,
      body.tenantId,
    );
    const cancelled = await previewStore.cancelPreviewRun({ id, tenantId: body.tenantId });
    await store.recordAudit({
      tenantId: body.tenantId,
      actorId: admin.adminId,
      action: 'preview.cancelled',
      resourceType: 'preview_run',
      resourceId: id,
      correlationId: getCorrelationId(request),
      outcome: 'SUCCESS',
      metadata: {},
    });
    return cancelled;
  });

  // --- Evidence-Bound Approvals ---
  app.post('/v1/previews/:id/approve', async (request, reply) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const body = parseBody(decisionSchema, request.body);
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.CONFIG_APPROVE,
      body.tenantId,
    );
    const run = await previewStore.getPreviewRun(id);
    if (!run || run.tenantId !== body.tenantId) {
      throw new NotFoundError(`Preview run "${id}" not found.`);
    }
    if (run.status !== 'COMPLETED' || !run.reportDigest) {
      throw new ConflictError('Only completed preview runs with evidence may be approved.');
    }
    if (run.verdict === Verdict.BLOCKED || run.verdict === Verdict.INCONCLUSIVE) {
      throw new ConflictError(`Cannot approve preview with verdict "${run.verdict}".`);
    }
    if (run.expiresAt && new Date(run.expiresAt).getTime() <= Date.now()) {
      throw new ConflictError('Preview evidence has expired.');
    }
    // Separation of duties: author of the preview/config may not self-approve.
    if (run.requestedBy === admin.adminId) {
      throw new ForbiddenError('Independent approval required: requester cannot self-approve.');
    }
    const approval = await previewStore.recordApproval({
      tenantId: body.tenantId,
      previewRunId: run.id,
      candidateVersionId: run.candidateVersionId,
      candidateDigest: run.candidateDigest,
      evidenceDigest: run.reportDigest,
      decision: 'APPROVED',
      reason: body.reason,
      decidedBy: admin.adminId,
      expiresAt: new Date(Date.now() + body.ttlSeconds * 1000).toISOString(),
    });
    await store.recordAudit({
      tenantId: body.tenantId,
      actorId: admin.adminId,
      action: 'approval.granted',
      resourceType: 'config_approval',
      resourceId: approval.id,
      correlationId: getCorrelationId(request),
      outcome: 'SUCCESS',
      metadata: { previewRunId: run.id, evidenceDigest: run.reportDigest },
    });
    return reply.code(201).send(approval);
  });

  app.post('/v1/previews/:id/reject', async (request, reply) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const body = parseBody(decisionSchema, request.body);
    const admin = requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.CONFIG_APPROVE,
      body.tenantId,
    );
    const run = await previewStore.getPreviewRun(id);
    if (!run || run.tenantId !== body.tenantId) {
      throw new NotFoundError(`Preview run "${id}" not found.`);
    }
    const approval = await previewStore.recordApproval({
      tenantId: body.tenantId,
      previewRunId: run.id,
      candidateVersionId: run.candidateVersionId,
      candidateDigest: run.candidateDigest,
      evidenceDigest: run.reportDigest ?? '',
      decision: 'REJECTED',
      reason: body.reason,
      decidedBy: admin.adminId,
      expiresAt: null,
    });
    await store.recordAudit({
      tenantId: body.tenantId,
      actorId: admin.adminId,
      action: 'approval.rejected',
      resourceType: 'config_approval',
      resourceId: approval.id,
      correlationId: getCorrelationId(request),
      outcome: 'SUCCESS',
      metadata: { previewRunId: run.id, reason: body.reason },
    });
    return reply.code(201).send(approval);
  });

  // --- Activation Eligibility ---
  app.get('/v1/config/versions/:id/eligibility', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const query = /** @type {{ fixtureSuiteVersionId?: string, baselineVersionId?: string }} */ (
      request.query ?? {}
    );
    const candidate = await store.getVersion(id);
    if (!candidate) {
      throw new NotFoundError(`Configuration version "${id}" not found.`);
    }
    requireAdminPermission(
      await authenticateAdmin(request),
      AdminPermission.CONFIG_READ,
      candidate.tenantId,
    );
    const previewRun = await previewStore.getLatestPreviewForCandidate({
      tenantId: candidate.tenantId,
      candidateVersionId: candidate.id,
    });
    const approval = previewRun
      ? await previewStore.getLatestApprovalForPreview({
          tenantId: candidate.tenantId,
          previewRunId: previewRun.id,
        })
      : null;

    const baselineVersion = query.baselineVersionId
      ? await store.getVersion(query.baselineVersionId)
      : null;
    const fixtureVersion = query.fixtureSuiteVersionId
      ? await previewStore.getFixtureSuiteVersion(query.fixtureSuiteVersionId)
      : null;

    const eligibility = evaluateActivationEligibility({
      previewRun,
      approval,
      currentBaselineDigest: baselineVersion
        ? baselineVersion.digest
        : (previewRun?.baselineDigest ?? null),
      currentCandidateDigest: candidate.digest,
      currentFixtureSuiteDigest: fixtureVersion
        ? fixtureVersion.digest
        : (previewRun?.fixtureSuiteDigest ?? ''),
      currentEvaluatorVersion: EVALUATOR_VERSION,
      currentBlockingPolicyVersion: BLOCKING_POLICY_VERSION,
    });

    return {
      candidateVersionId: candidate.id,
      candidateDigest: candidate.digest,
      previewRunId: previewRun?.id ?? null,
      verdict: previewRun?.verdict ?? null,
      ...eligibility,
    };
  });
}
