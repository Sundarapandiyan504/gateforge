# GateForge — Multi-Replica Consistency

Last updated: 2026-12-25

- **Control plane (`apps/control-api`)**: multiple replicas share PostgreSQL with database-enforced constraints (`UNIQUE`, `ON DELETE RESTRICT`) and optimistic revision checks (`WHERE revision = expectedRevision`). No process-local locking is assumed.
- **Rate limiting (`packages/rate-limiter`)**: multiple gateway replicas share Redis via atomic Lua `EVALSHA` (no replica ID or config version in keys).
- **Health & circuit breakers (`packages/load-balancer`, `packages/resilience`)**: replica-local by design in MVP (documented limitation).
- **API key revocation**: immediate on the replica processing revocation; bounded by `cacheTtlMs` (`30s`) across other replicas until Phase 8 wires Redis Pub/Sub invalidation.
