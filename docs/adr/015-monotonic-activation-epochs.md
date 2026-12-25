# ADR-015: Monotonic Activation Epochs

- **Status**: Accepted
- **Date**: 2026-12-25

## Decision

Every activation and rollback increments a tenant-scoped integer `activation_epoch` using compare-and-set (`WHERE tenant_id = ? AND activation_epoch = expectedEpoch`). Rollback creates a new higher epoch rather than mutating history.

## Consequences

- Concurrent activation races resolve cleanly to exactly 1 winner and `409 Conflict` for stale callers.
- Gateway replicas safely ignore duplicate or lower-epoch notifications monotonically.
