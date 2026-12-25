# GateForge — Database Design (Phase 6)

Last updated: 2026-12-25

Migrations live in `migrations/` as native ES Module JavaScript executed by Kysely Migrator:

- `001_initial_foundation.js`: `system_metadata`
- `002_control_plane_schema.js`: `tenants`, `administrators`, `tenant_memberships`, `api_keys`, `config_drafts`, `config_versions`, `audit_events`

## Entity Relationship Diagram

```mermaid
erDiagram
    tenants ||--o{ tenant_memberships : has
    administrators ||--o{ tenant_memberships : holds
    tenants ||--o{ api_keys : owns
    tenants ||--o{ config_drafts : owns
    tenants ||--o{ config_versions : publishes
    tenants ||--o{ audit_events : scopes
```

## Key Design Decisions

- **Immutable JSONB snapshots**: `config_versions.payload_jsonb` stores the exact validated, canonicalized gateway configuration paired with its SHA-256 `digest` and `UNIQUE(tenant_id, version)`.
- **Optimistic concurrency**: `config_drafts.revision` increments on every update; stale `expectedRevision` returns HTTP `409 Conflict`.
- **Tenant-scoped indexes**: `idx_api_keys_tenant_created`, `idx_config_drafts_tenant_updated`, `idx_config_versions_tenant_created`, `idx_audit_events_tenant_created`.
- **Safe deletion**: `ON DELETE RESTRICT` foreign keys protect tenant history from accidental cascade deletion.
- **Deferred tables**: `fixture_suites`, `test_runs`, `config_approvals`, `active_configurations`, `activations`, and `replica_acks` belong to Phases 7 & 8.
