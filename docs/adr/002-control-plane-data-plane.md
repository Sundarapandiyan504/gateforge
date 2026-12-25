# ADR 002: Separate Control Plane and Data Plane with PostgreSQL Authority

- **Status**: Accepted
- **Date**: 2026-12-25

## Context

An API gateway must remain fast, predictable, and resilient during database slowdowns or admin API failures, while still providing strong governance (immutable versions, test evidence, approvals, audit trail, and safe rollback) for configuration changes.

## Decision

1. Split GateForge into separate Fastify applications:
   - **`apps/gateway` (Data Plane)**: Stateless HTTP/1.1 streaming proxy using Undici. Serves compiled immutable in-memory configuration snapshots. **Never queries PostgreSQL on the request hot path.**
   - **`apps/control-api` (Control Plane)**: Authenticated private admin plane managing tenants, configuration versions, preview runs, approvals, activations, rollbacks, and audit events backed by PostgreSQL.
   - **`apps/rollout-worker`**: Coordinates rollout notifications and replica acknowledgement tracking.
2. **PostgreSQL is the single authoritative store** for configurations, active epochs (`active_configurations`), approvals, test evidence, and audit logs.
3. **Redis Pub/Sub is notification-only**, never authoritative state. Replicas verify SHA-256 digests, compile snapshots before swapping, acknowledge applied epochs, and run periodic polling fallback to recover from missed messages or Redis outages.
4. **Activation uses atomic PostgreSQL compare-and-set (CAS)** on `expected_prior_epoch` to prevent concurrent rollout races and stale approvals.
5. **Versioned policy documents are stored as JSONB snapshots** in `config_versions` paired with relational governance tables, enabling atomic immutable reads and deterministic SHA-256 digests.

## Consequences

### Positive

- Data-plane latency and availability are decoupled from control-plane load and PostgreSQL availability during short outages.
- Multiple gateway replicas scale horizontally with shared Redis rate limiting.
- Rollback is deterministic: republish a previously validated immutable config under a new monotonically increasing activation epoch.

### Negative

- Configuration propagation across replicas is **eventually consistent**, not globally atomic. Requires explicit bounded staleness policy and `replica_acks` visibility.
- Slightly more operational components (two apps + rollout worker + PG + Redis) than a single monolithic proxy.
