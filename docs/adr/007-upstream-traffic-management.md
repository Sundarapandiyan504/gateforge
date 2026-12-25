# ADR 007: Replica-Local Upstream Load Balancing, Health, and Circuit Breakers

- **Status**: Accepted
- **Date**: 2026-12-25

## Decision

1. Implement smooth weighted round-robin and sequential round-robin inside `@gateforge/load-balancer` without duplicating instance references.
2. Keep instance health state (`UNKNOWN`/`HEALTHY`/`UNHEALTHY`/`DRAINING`/`DISABLED`) and `CircuitBreaker` state **local to each gateway replica** for the MVP to avoid adding consensus/coordination overhead on the hot path.
3. Combine passive failure classification (ignoring `401`/`403`/`429`/client disconnects) with bounded, non-overlapping active health probes.

## Consequences

- Zero extra network hops for load-balancing decisions.
- Replicas detect and recover from upstream outages independently; transient divergence between replicas is expected and documented.
