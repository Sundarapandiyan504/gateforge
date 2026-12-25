# ADR 009: PostgreSQL Authoritative Store With JSONB Immutable Snapshots

- **Status**: Accepted
- **Date**: 2026-12-25

## Decision

1. Use PostgreSQL (via `pg` + Kysely + native ESM JS migrations) as the single authoritative store for control-plane entities.
2. Store immutable versioned policy snapshots as canonical JSONB (`config_versions.payload_jsonb`) paired with a deterministic SHA-256 `digest` and relational governance columns.
3. Exclude PostgreSQL from the gateway request-processing hot path.
4. Use optimistic concurrency (`revision`) on editable drafts rather than long-held row locks.

## Consequences

- Atomic immutable reads, deterministic digests, and simple rollout synchronization in Phase 8.
- Avoids brittle cross-table joins when validating or publishing full gateway snapshots.
