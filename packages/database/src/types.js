/**
 * JSDoc database schema definitions for GateForge (Phases 1 & 6).
 */

/**
 * @typedef {object} SystemMetadataTable
 * @property {string} key
 * @property {Record<string, unknown>} value_json
 * @property {import('kysely').Generated<Date>} created_at
 * @property {import('kysely').Generated<Date>} updated_at
 */

/**
 * @typedef {object} TenantsTable
 * @property {string} id
 * @property {string} name
 * @property {string} slug
 * @property {'ACTIVE' | 'SUSPENDED'} status
 * @property {import('kysely').Generated<Date>} created_at
 * @property {import('kysely').Generated<Date>} updated_at
 */

/**
 * @typedef {object} AdministratorsTable
 * @property {string} id
 * @property {string} email
 * @property {string} display_name
 * @property {boolean} is_super_admin
 * @property {'ACTIVE' | 'SUSPENDED'} status
 * @property {import('kysely').Generated<Date>} created_at
 * @property {import('kysely').Generated<Date>} updated_at
 */

/**
 * @typedef {object} TenantMembershipsTable
 * @property {string} id
 * @property {string} tenant_id
 * @property {string} administrator_id
 * @property {'TENANT_ADMIN' | 'CONFIG_EDITOR' | 'REVIEWER' | 'VIEWER'} role
 * @property {import('kysely').Generated<Date>} created_at
 */

/**
 * @typedef {object} ApiKeysTable
 * @property {string} key_id
 * @property {string} key_prefix
 * @property {string} key_hash_hex
 * @property {string} tenant_id
 * @property {string} principal_id
 * @property {string[]} roles_jsonb
 * @property {string[]} scopes_jsonb
 * @property {Date | null} expires_at
 * @property {Date | null} revoked_at
 * @property {string | null} rotated_to_key_id
 * @property {import('kysely').Generated<Date>} created_at
 */

/**
 * @typedef {object} ConfigDraftsTable
 * @property {string} id
 * @property {string} tenant_id
 * @property {string} name
 * @property {string | null} base_version_id
 * @property {number} revision
 * @property {'DRAFT' | 'ARCHIVED'} status
 * @property {Record<string, unknown>} payload_jsonb
 * @property {string} created_by
 * @property {string} updated_by
 * @property {import('kysely').Generated<Date>} created_at
 * @property {import('kysely').Generated<Date>} updated_at
 */

/**
 * @typedef {object} ConfigVersionsTable
 * @property {string} id
 * @property {string} tenant_id
 * @property {string} version
 * @property {string} digest
 * @property {'PUBLISHED' | 'SUPERSEDED'} state
 * @property {Record<string, unknown>} payload_jsonb
 * @property {string | null} draft_id
 * @property {string} published_by
 * @property {import('kysely').Generated<Date>} created_at
 */

/**
 * @typedef {object} AuditEventsTable
 * @property {string} id
 * @property {string | null} tenant_id
 * @property {string} actor_id
 * @property {string} action
 * @property {string} resource_type
 * @property {string} resource_id
 * @property {string | null} correlation_id
 * @property {'SUCCESS' | 'DENIED' | 'FAILURE'} outcome
 * @property {Record<string, unknown>} metadata_jsonb
 * @property {import('kysely').Generated<Date>} created_at
 */

/**
 * @typedef {object} FixtureSuitesTable
 * @property {string} id
 * @property {string} tenant_id
 * @property {string} name
 * @property {string} description
 * @property {Record<string, unknown>} draft_payload_jsonb
 * @property {number} revision
 * @property {string} created_by
 * @property {string} updated_by
 * @property {import('kysely').Generated<Date>} created_at
 * @property {import('kysely').Generated<Date>} updated_at
 */

/**
 * @typedef {object} FixtureSuiteVersionsTable
 * @property {string} id
 * @property {string} tenant_id
 * @property {string} suite_id
 * @property {string} version
 * @property {string} digest
 * @property {Record<string, unknown>} payload_jsonb
 * @property {number} fixture_count
 * @property {string} published_by
 * @property {import('kysely').Generated<Date>} created_at
 */

/**
 * @typedef {object} PreviewRunsTable
 * @property {string} id
 * @property {string} tenant_id
 * @property {string | null} baseline_version_id
 * @property {string | null} baseline_digest
 * @property {string} candidate_version_id
 * @property {string} candidate_digest
 * @property {string} fixture_suite_version_id
 * @property {string} fixture_suite_digest
 * @property {string} evaluator_version
 * @property {string} blocking_policy_version
 * @property {'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED'} status
 * @property {'BLOCKED' | 'REQUIRES_REVIEW' | 'ELIGIBLE' | 'INCONCLUSIVE' | null} verdict
 * @property {Record<string, unknown>} summary_jsonb
 * @property {string | null} report_digest
 * @property {string} requested_by
 * @property {string | null} error_code
 * @property {import('kysely').Generated<Date>} created_at
 * @property {Date | null} started_at
 * @property {Date | null} completed_at
 * @property {Date | null} expires_at
 */

/**
 * @typedef {object} PreviewFindingsTable
 * @property {string} id
 * @property {string} tenant_id
 * @property {string} preview_run_id
 * @property {string} code
 * @property {'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO'} severity
 * @property {boolean} blocking
 * @property {string | null} route_id
 * @property {string | null} fixture_id
 * @property {string} scope
 * @property {Record<string, unknown>} finding_jsonb
 * @property {import('kysely').Generated<Date>} created_at
 */

/**
 * @typedef {object} ConfigApprovalsTable
 * @property {string} id
 * @property {string} tenant_id
 * @property {string} preview_run_id
 * @property {string} candidate_version_id
 * @property {string} candidate_digest
 * @property {string} evidence_digest
 * @property {'APPROVED' | 'REJECTED'} decision
 * @property {string} reason
 * @property {string} decided_by
 * @property {import('kysely').Generated<Date>} created_at
 * @property {Date | null} expires_at
 * @property {Date | null} revoked_at
 */

/**
 * @typedef {object} ActiveConfigurationsTable
 * @property {string} tenant_id
 * @property {string} configuration_version_id
 * @property {string} configuration_digest
 * @property {number} activation_epoch
 * @property {string} activation_id
 * @property {import('kysely').Generated<Date>} updated_at
 */

/**
 * @typedef {object} ConfigActivationsTable
 * @property {string} id
 * @property {string} tenant_id
 * @property {string | null} previous_version_id
 * @property {string} target_version_id
 * @property {number} previous_epoch
 * @property {number} target_epoch
 * @property {string} preview_run_id
 * @property {string | null} approval_id
 * @property {string} evidence_digest
 * @property {'ACTIVATE' | 'ROLLBACK'} operation_type
 * @property {'COMMITTED' | 'DISTRIBUTING' | 'CONVERGED' | 'DEGRADED' | 'TIMED_OUT' | 'SUPERSEDED'} status
 * @property {string | null} idempotency_key
 * @property {string} requested_by
 * @property {string} reason
 * @property {import('kysely').Generated<Date>} created_at
 * @property {Date | null} completed_at
 */

/**
 * @typedef {object} GatewayReplicasTable
 * @property {string} replica_id
 * @property {string} instance_session_id
 * @property {string} deployment_group
 * @property {string} readiness_status
 * @property {string} gateway_version
 * @property {import('kysely').Generated<Date>} last_heartbeat_at
 * @property {import('kysely').Generated<Date>} started_at
 */

/**
 * @typedef {object} ReplicaAcksTable
 * @property {string} activation_id
 * @property {string} replica_id
 * @property {string} instance_session_id
 * @property {number} applied_epoch
 * @property {string} applied_digest
 * @property {'APPLIED' | 'FAILED' | 'STALE'} status
 * @property {string | null} error_code
 * @property {import('kysely').Generated<Date>} acknowledged_at
 */

/**
 * @typedef {object} ConfigurationOutboxTable
 * @property {string} id
 * @property {string} event_type
 * @property {string} aggregate_id
 * @property {string} tenant_id
 * @property {Record<string, unknown>} payload_jsonb
 * @property {'PENDING' | 'CLAIMED' | 'PUBLISHED' | 'FAILED'} status
 * @property {number} attempt_count
 * @property {import('kysely').Generated<Date>} next_attempt_at
 * @property {import('kysely').Generated<Date>} created_at
 * @property {Date | null} published_at
 */

/**
 * @typedef {object} GateForgeDatabase
 * @property {SystemMetadataTable} system_metadata
 * @property {TenantsTable} tenants
 * @property {AdministratorsTable} administrators
 * @property {TenantMembershipsTable} tenant_memberships
 * @property {ApiKeysTable} api_keys
 * @property {ConfigDraftsTable} config_drafts
 * @property {ConfigVersionsTable} config_versions
 * @property {AuditEventsTable} audit_events
 * @property {FixtureSuitesTable} fixture_suites
 * @property {FixtureSuiteVersionsTable} fixture_suite_versions
 * @property {PreviewRunsTable} preview_runs
 * @property {PreviewFindingsTable} preview_findings
 * @property {ConfigApprovalsTable} config_approvals
 * @property {ActiveConfigurationsTable} active_configurations
 * @property {ConfigActivationsTable} config_activations
 * @property {GatewayReplicasTable} gateway_replicas
 * @property {ReplicaAcksTable} replica_acks
 * @property {ConfigurationOutboxTable} configuration_outbox
 */

export {};
