# ADR-013: PostgreSQL-Authoritative Activation & Transactional Outbox

- **Status**: Accepted
- **Date**: 2026-12-25

## Decision

1. `active_configurations`, `config_activations`, `gateway_replicas`, `replica_acks`, and `configuration_outbox` live in PostgreSQL 17 as the sole authoritative deployment state.
2. Activation writes update the active pointer, activation history, audit event, and outbox row inside one database transaction.
3. Redis Pub/Sub carries only hint notifications; gateways always fetch and SHA-256 verify authoritative versions from the control plane.

## Consequences

- Zero lost committed activations even during Redis outages.
- No PostgreSQL dependency on the gateway's normal request path.
