# GateForge — Load Balancing Architecture

Last updated: 2026-12-25

Implemented in `packages/load-balancer` (`@gateforge/load-balancer`).

## 1. Strategies

- **`ROUND_ROBIN`**: sequential rotation across eligible instances with safe counter rollover (`% 1_000_000_000`).
- **`WEIGHTED_ROUND_ROBIN`**: NGINX-style **smooth weighted round robin** distributing traffic proportionally without duplicating instance entries in memory (verified `5:3:2` → exact `50:30:20` unit and `25:15:10` HTTP).

Least-connections and consistent hashing are deferred as future enhancements.

## 2. Eligibility Filtering

`UpstreamPoolSelector.select(excludeIds)` excludes instances that are:

- `enabled: false`
- In `excludeIds` (used to pick an alternate instance on safe retry)
- Marked `UNHEALTHY`, `DRAINING`, or `DISABLED` by `InstanceHealthTracker`
- Blocked by an open or probe-saturated `CircuitBreaker`

## 3. Replica-Local State Limitation

Health and circuit-breaker state are intentionally **replica-local** in the MVP. GateForge does not claim globally synchronized upstream health or breaker states across replicas.
