import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '@gateforge/contracts';
import {
  BLOCKING_POLICY_VERSION,
  EVALUATOR_VERSION,
  evaluateActivationEligibility,
} from '@gateforge/policy-core';

export const CONFIG_ACTIVATION_CHANNEL = 'gateforge:config:activation';
export const CREDENTIAL_INVALIDATION_CHANNEL = 'gateforge:credentials:invalidate';

/**
 * PostgreSQL-authoritative distributed activation, outbox, replica, and acknowledgement store.
 * Every activation re-verifies eligibility INSIDE the database transaction and bumps the
 * activation epoch monotonically with compare-and-set protection.
 * @param {import('@gateforge/database').GateForgeKysely} db
 */
export function createPostgresActivationStore(db) {
  /** @param {any} row */
  const mapActive = (row) => ({
    tenantId: row.tenant_id,
    configurationVersionId: row.configuration_version_id,
    configurationDigest: row.configuration_digest.trim(),
    activationEpoch: Number(row.activation_epoch),
    activationId: row.activation_id,
    updatedAt: new Date(row.updated_at).toISOString(),
  });

  /** @param {any} row */
  const mapActivation = (row) => ({
    id: row.id,
    tenantId: row.tenant_id,
    previousVersionId: row.previous_version_id ?? null,
    targetVersionId: row.target_version_id,
    previousEpoch: Number(row.previous_epoch),
    targetEpoch: Number(row.target_epoch),
    previewRunId: row.preview_run_id,
    approvalId: row.approval_id ?? null,
    evidenceDigest: row.evidence_digest.trim(),
    operationType: row.operation_type,
    status: row.status,
    idempotencyKey: row.idempotency_key ?? null,
    requestedBy: row.requested_by,
    reason: row.reason,
    createdAt: new Date(row.created_at).toISOString(),
    completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
  });

  /** @param {any} row */
  const mapReplica = (row) => ({
    replicaId: row.replica_id,
    instanceSessionId: row.instance_session_id,
    deploymentGroup: row.deployment_group,
    readinessStatus: row.readiness_status,
    gatewayVersion: row.gateway_version,
    lastHeartbeatAt: new Date(row.last_heartbeat_at).toISOString(),
    startedAt: new Date(row.started_at).toISOString(),
  });

  return {
    /**
     * Atomically verify eligibility, bump monotonic epoch (CAS), record activation,
     * audit event, and transactional outbox event in ONE PostgreSQL transaction.
     * @param {{
     *   tenantId: string,
     *   targetVersionId: string,
     *   expectedEpoch: number,
     *   previewRunId: string,
     *   operationType?: 'ACTIVATE' | 'ROLLBACK',
     *   idempotencyKey?: string | null,
     *   requestedBy: string,
     *   reason: string,
     *   correlationId?: string | null,
     *   requireSeparateApprover?: boolean,
     * }} input
     */
    async activateVersion(input) {
      const operationType = input.operationType ?? 'ACTIVATE';
      const requireSeparateApprover = input.requireSeparateApprover !== false;

      return db.transaction().execute(async (trx) => {
        // 1. Idempotency check
        if (input.idempotencyKey) {
          const existingIdem = await trx
            .selectFrom('config_activations')
            .selectAll()
            .where('tenant_id', '=', input.tenantId)
            .where('idempotency_key', '=', input.idempotencyKey)
            .executeTakeFirst();
          if (existingIdem) {
            if (
              existingIdem.target_version_id !== input.targetVersionId ||
              existingIdem.preview_run_id !== input.previewRunId ||
              existingIdem.operation_type !== operationType
            ) {
              throw new ConflictError(
                'Idempotency key already used with different activation parameters.',
              );
            }
            return { idempotentReplay: true, activation: mapActivation(existingIdem) };
          }
        }

        // 2. Load current authoritative active pointer
        const active = await trx
          .selectFrom('active_configurations')
          .selectAll()
          .where('tenant_id', '=', input.tenantId)
          .executeTakeFirst();

        const currentEpoch = active ? Number(active.activation_epoch) : 0;
        const currentBaselineDigest = active ? active.configuration_digest.trim() : null;
        if (currentEpoch !== input.expectedEpoch) {
          throw new ConflictError(
            `Activation epoch conflict: expected ${input.expectedEpoch}, current is ${currentEpoch}.`,
          );
        }

        // 3. Load immutable target version
        const target = await trx
          .selectFrom('config_versions')
          .selectAll()
          .where('id', '=', input.targetVersionId)
          .where('tenant_id', '=', input.tenantId)
          .executeTakeFirst();
        if (!target) {
          throw new NotFoundError(
            `Target configuration version "${input.targetVersionId}" not found.`,
          );
        }
        const targetDigest = target.digest.trim();

        // 4. Load associated preview run & approval
        const preview = await trx
          .selectFrom('preview_runs')
          .selectAll()
          .where('id', '=', input.previewRunId)
          .where('tenant_id', '=', input.tenantId)
          .executeTakeFirst();
        if (!preview) {
          throw new NotFoundError(`Preview run "${input.previewRunId}" not found.`);
        }
        if (preview.candidate_version_id !== target.id) {
          throw new ConflictError('Preview run does not match target configuration version.');
        }

        const approval = await trx
          .selectFrom('config_approvals')
          .selectAll()
          .where('tenant_id', '=', input.tenantId)
          .where('preview_run_id', '=', preview.id)
          .orderBy('created_at', 'desc')
          .executeTakeFirst();

        if (
          requireSeparateApprover &&
          approval &&
          approval.decision === 'APPROVED' &&
          approval.decided_by === preview.requested_by
        ) {
          throw new ForbiddenError('Separation of duties violation: self-approval rejected.');
        }

        // 5. Re-evaluate activation eligibility authoritatively INSIDE transaction
        const eligibility = evaluateActivationEligibility({
          previewRun: {
            status: preview.status,
            verdict: preview.verdict ?? null,
            baselineDigest: preview.baseline_digest ? preview.baseline_digest.trim() : null,
            candidateDigest: preview.candidate_digest.trim(),
            fixtureSuiteDigest: preview.fixture_suite_digest.trim(),
            evaluatorVersion: preview.evaluator_version,
            blockingPolicyVersion: preview.blocking_policy_version,
            reportDigest: preview.report_digest ? preview.report_digest.trim() : null,
            expiresAt: preview.expires_at ? new Date(preview.expires_at).toISOString() : null,
          },
          approval: approval
            ? {
                decision: approval.decision,
                evidenceDigest: approval.evidence_digest.trim(),
                candidateDigest: approval.candidate_digest.trim(),
                revokedAt: approval.revoked_at ? new Date(approval.revoked_at).toISOString() : null,
                expiresAt: approval.expires_at ? new Date(approval.expires_at).toISOString() : null,
              }
            : null,
          currentBaselineDigest,
          currentCandidateDigest: targetDigest,
          currentFixtureSuiteDigest: preview.fixture_suite_digest.trim(),
          currentEvaluatorVersion: EVALUATOR_VERSION,
          currentBlockingPolicyVersion: BLOCKING_POLICY_VERSION,
        });

        if (!eligibility.eligible) {
          throw new ConflictError(
            `Configuration is not eligible for activation: ${eligibility.reasons.join(', ')}.`,
          );
        }

        // 6. Monotonic CAS update on active_configurations
        const nextEpoch = currentEpoch + 1;
        const activationId = `act_${randomUUID().slice(0, 12)}`;
        const now = new Date();

        if (!active) {
          try {
            await trx
              .insertInto('active_configurations')
              .values({
                tenant_id: input.tenantId,
                configuration_version_id: target.id,
                configuration_digest: targetDigest,
                activation_epoch: nextEpoch,
                activation_id: activationId,
                updated_at: now,
              })
              .execute();
          } catch (err) {
            if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
              throw new ConflictError('Concurrent initial activation detected.');
            }
            throw err;
          }
        } else {
          const updated = await trx
            .updateTable('active_configurations')
            .set({
              configuration_version_id: target.id,
              configuration_digest: targetDigest,
              activation_epoch: nextEpoch,
              activation_id: activationId,
              updated_at: now,
            })
            .where('tenant_id', '=', input.tenantId)
            .where('activation_epoch', '=', currentEpoch)
            .returningAll()
            .executeTakeFirst();
          if (!updated) {
            throw new ConflictError('Concurrent activation conflict (epoch changed).');
          }
        }

        // 7. Insert activation record
        const activationRow = await trx
          .insertInto('config_activations')
          .values({
            id: activationId,
            tenant_id: input.tenantId,
            previous_version_id: active?.configuration_version_id ?? null,
            target_version_id: target.id,
            previous_epoch: currentEpoch,
            target_epoch: nextEpoch,
            preview_run_id: preview.id,
            approval_id: approval?.id ?? null,
            evidence_digest: preview.report_digest ? preview.report_digest.trim() : '',
            operation_type: operationType,
            status: 'COMMITTED',
            idempotency_key: input.idempotencyKey ?? null,
            requested_by: input.requestedBy,
            reason: input.reason,
            completed_at: null,
          })
          .returningAll()
          .executeTakeFirstOrThrow();

        // 8. Transactional outbox event (hint-only payload)
        const eventId = `evt_${randomUUID().slice(0, 12)}`;
        const eventPayload = {
          eventId,
          eventType: operationType === 'ROLLBACK' ? 'CONFIG_ROLLED_BACK' : 'CONFIG_ACTIVATED',
          tenantId: input.tenantId,
          activationId,
          configurationVersionId: target.id,
          epoch: nextEpoch,
          digest: targetDigest,
        };
        await trx
          .insertInto('configuration_outbox')
          .values({
            id: eventId,
            event_type: eventPayload.eventType,
            aggregate_id: activationId,
            tenant_id: input.tenantId,
            payload_jsonb: sql`${JSON.stringify(eventPayload)}::jsonb`,
            status: 'PENDING',
            attempt_count: 0,
            published_at: null,
          })
          .execute();

        // 9. Atomic audit record
        await trx
          .insertInto('audit_events')
          .values({
            id: `aud_${randomUUID().slice(0, 12)}`,
            tenant_id: input.tenantId,
            actor_id: input.requestedBy,
            action: operationType === 'ROLLBACK' ? 'config.rolled_back' : 'config.activated',
            resource_type: 'config_activation',
            resource_id: activationId,
            correlation_id: input.correlationId ?? null,
            outcome: 'SUCCESS',
            metadata_jsonb: sql`${JSON.stringify({
              previousEpoch: currentEpoch,
              targetEpoch: nextEpoch,
              targetVersionId: target.id,
              targetDigest,
            })}::jsonb`,
          })
          .execute();

        return { idempotentReplay: false, activation: mapActivation(activationRow) };
      });
    },

    /**
     * Queue a hint-only credential invalidation event via the transactional outbox.
     * NEVER puts raw API keys or digests into Redis Pub/Sub payloads.
     * @param {{ tenantId: string, apiKeyId: string, eventType: 'API_KEY_REVOKED' | 'API_KEY_ROTATED', actorId: string }} input
     */
    async enqueueCredentialInvalidation(input) {
      const eventId = `evt_${randomUUID().slice(0, 12)}`;
      const payload = {
        eventId,
        eventType: input.eventType,
        tenantId: input.tenantId,
        apiKeyId: input.apiKeyId,
        revision: Date.now(),
      };
      await db
        .insertInto('configuration_outbox')
        .values({
          id: eventId,
          event_type: input.eventType,
          aggregate_id: input.apiKeyId,
          tenant_id: input.tenantId,
          payload_jsonb: sql`${JSON.stringify(payload)}::jsonb`,
          status: 'PENDING',
          attempt_count: 0,
          published_at: null,
        })
        .execute();
      return payload;
    },

    /** @param {string} tenantId */
    async getActiveConfiguration(tenantId) {
      const row = await db
        .selectFrom('active_configurations')
        .selectAll()
        .where('tenant_id', '=', tenantId)
        .executeTakeFirst();
      return row ? mapActive(row) : null;
    },

    /** @param {string} id */
    async getActivation(id) {
      const row = await db
        .selectFrom('config_activations')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row ? mapActivation(row) : null;
    },

    /** @param {{ tenantId: string, limit: number, offset: number }} input */
    async listActivations(input) {
      const rows = await db
        .selectFrom('config_activations')
        .selectAll()
        .where('tenant_id', '=', input.tenantId)
        .orderBy('target_epoch', 'desc')
        .limit(input.limit)
        .offset(input.offset)
        .execute();
      const countRow = await db
        .selectFrom('config_activations')
        .select((eb) => eb.fn.countAll().as('total'))
        .where('tenant_id', '=', input.tenantId)
        .executeTakeFirst();
      return { items: rows.map(mapActivation), total: Number(countRow?.total ?? 0) };
    },

    /** @param {string} activationId */
    async listReplicaAcks(activationId) {
      const rows = await db
        .selectFrom('replica_acks')
        .selectAll()
        .where('activation_id', '=', activationId)
        .orderBy('acknowledged_at', 'desc')
        .execute();
      return rows.map((r) => ({
        activationId: r.activation_id,
        replicaId: r.replica_id,
        instanceSessionId: r.instance_session_id,
        appliedEpoch: Number(r.applied_epoch),
        appliedDigest: r.applied_digest.trim(),
        status: r.status,
        errorCode: r.error_code ?? null,
        acknowledgedAt: new Date(r.acknowledged_at).toISOString(),
      }));
    },

    /**
     * Register or refresh a gateway replica session.
     * @param {{ replicaId: string, instanceSessionId: string, deploymentGroup?: string, gatewayVersion?: string, readinessStatus?: string }} input
     */
    async registerReplica(input) {
      const now = new Date();
      const row = await db
        .insertInto('gateway_replicas')
        .values({
          replica_id: input.replicaId,
          instance_session_id: input.instanceSessionId,
          deployment_group: input.deploymentGroup ?? 'default',
          readiness_status: input.readinessStatus ?? 'READY',
          gateway_version: input.gatewayVersion ?? '0.1.0',
          last_heartbeat_at: now,
          started_at: now,
        })
        .onConflict((oc) =>
          oc.column('replica_id').doUpdateSet({
            instance_session_id: input.instanceSessionId,
            deployment_group: input.deploymentGroup ?? 'default',
            readiness_status: input.readinessStatus ?? 'READY',
            gateway_version: input.gatewayVersion ?? '0.1.0',
            last_heartbeat_at: now,
          }),
        )
        .returningAll()
        .executeTakeFirstOrThrow();
      return mapReplica(row);
    },

    /** @param {{ replicaId: string, instanceSessionId: string, readinessStatus?: string }} input */
    async heartbeatReplica(input) {
      const updated = await db
        .updateTable('gateway_replicas')
        .set({
          readiness_status: input.readinessStatus ?? 'READY',
          last_heartbeat_at: new Date(),
        })
        .where('replica_id', '=', input.replicaId)
        .where('instance_session_id', '=', input.instanceSessionId)
        .returningAll()
        .executeTakeFirst();
      if (!updated) {
        throw new NotFoundError(`Replica session "${input.replicaId}" not registered.`);
      }
      return mapReplica(updated);
    },

    /** @param {string} [deploymentGroup] */
    async listReplicas(deploymentGroup) {
      let query = db.selectFrom('gateway_replicas').selectAll();
      if (deploymentGroup) {
        query = query.where('deployment_group', '=', deploymentGroup);
      }
      const rows = await query.orderBy('replica_id', 'asc').execute();
      return rows.map(mapReplica);
    },

    /** @param {string} replicaId */
    async getReplica(replicaId) {
      const row = await db
        .selectFrom('gateway_replicas')
        .selectAll()
        .where('replica_id', '=', replicaId)
        .executeTakeFirst();
      return row ? mapReplica(row) : null;
    },

    /**
     * Record an idempotent replica acknowledgement and update activation convergence status.
     * @param {{
     *   activationId: string,
     *   replicaId: string,
     *   instanceSessionId: string,
     *   epoch: number,
     *   digest: string,
     *   status: 'APPLIED' | 'FAILED' | 'STALE',
     *   errorCode?: string | null,
     * }} input
     */
    async acknowledgeActivation(input) {
      return db.transaction().execute(async (trx) => {
        // Lock the parent activation row so concurrent replica acks serialize cleanly
        // and never miss each other when computing CONVERGED status under READ COMMITTED.
        const activation = await trx
          .selectFrom('config_activations')
          .selectAll()
          .where('id', '=', input.activationId)
          .forUpdate()
          .executeTakeFirst();
        if (!activation) {
          throw new NotFoundError(`Activation "${input.activationId}" not found.`);
        }
        if (input.epoch < Number(activation.target_epoch) && input.status === 'APPLIED') {
          throw new ValidationError('Cannot acknowledge APPLIED for an older epoch.');
        }

        await trx
          .insertInto('replica_acks')
          .values({
            activation_id: input.activationId,
            replica_id: input.replicaId,
            instance_session_id: input.instanceSessionId,
            applied_epoch: input.epoch,
            applied_digest: input.digest,
            status: input.status,
            error_code: input.errorCode ?? null,
          })
          .onConflict((oc) =>
            oc.columns(['activation_id', 'replica_id', 'instance_session_id']).doUpdateSet({
              applied_epoch: input.epoch,
              applied_digest: input.digest,
              status: input.status,
              error_code: input.errorCode ?? null,
              acknowledged_at: new Date(),
            }),
          )
          .execute();

        // Update activation convergence state against currently registered replicas
        const replicas = await trx.selectFrom('gateway_replicas').selectAll().execute();
        const acks = await trx
          .selectFrom('replica_acks')
          .selectAll()
          .where('activation_id', '=', input.activationId)
          .execute();
        const appliedReplicaIds = new Set(
          acks.filter((a) => a.status === 'APPLIED').map((a) => a.replica_id),
        );
        const hasFailure = acks.some((a) => a.status === 'FAILED');
        const converged =
          replicas.length > 0 && replicas.every((r) => appliedReplicaIds.has(r.replica_id));

        const nextStatus = hasFailure ? 'DEGRADED' : converged ? 'CONVERGED' : 'DISTRIBUTING';
        await trx
          .updateTable('config_activations')
          .set({
            status: nextStatus,
            completed_at: nextStatus === 'CONVERGED' ? new Date() : null,
          })
          .where('id', '=', input.activationId)
          .execute();

        return { activationId: input.activationId, status: nextStatus };
      });
    },

    /** @param {number} [limit] */
    async claimPendingOutboxEvents(limit = 20) {
      return db.transaction().execute(async (trx) => {
        const rows = await trx
          .selectFrom('configuration_outbox')
          .selectAll()
          .where('status', '=', 'PENDING')
          .orderBy('created_at', 'asc')
          .limit(limit)
          .execute();
        if (rows.length === 0) {
          return [];
        }
        const ids = rows.map((r) => r.id);
        await trx
          .updateTable('configuration_outbox')
          .set({ status: 'CLAIMED', attempt_count: sql`attempt_count + 1` })
          .where('id', 'in', ids)
          .execute();
        return rows.map((r) => ({
          id: r.id,
          eventType: r.event_type,
          aggregateId: r.aggregate_id,
          tenantId: r.tenant_id,
          payload: r.payload_jsonb,
          attemptCount: Number(r.attempt_count) + 1,
        }));
      });
    },

    /** @param {string} id */
    async markOutboxPublished(id) {
      await db
        .updateTable('configuration_outbox')
        .set({ status: 'PUBLISHED', published_at: new Date() })
        .where('id', '=', id)
        .execute();
    },

    /** @param {{ id: string, delayMs?: number }} input */
    async releaseOutboxForRetry(input) {
      const nextAt = new Date(Date.now() + (input.delayMs ?? 1000));
      await db
        .updateTable('configuration_outbox')
        .set({ status: 'PENDING', next_attempt_at: nextAt })
        .where('id', '=', input.id)
        .execute();
    },
  };
}
