# ADR 006: Atomic Redis Lua Token Bucket

- **Status**: Accepted
- **Date**: 2026-12-25

## Context

Horizontally scaled gateway replicas must enforce shared quotas atomically without read-modify-write races, floating-point drift, or per-request PostgreSQL lookups.

## Decision

1. Use a single Redis Lua script (`scripts/token-bucket.lua`) executed via cached `EVALSHA` (one round trip per request) using Redis server `TIME` as the authoritative clock.
2. Scale token counters by `TOKEN_SCALE = 1000` (integer micro-tokens) in both Lua and the pure JS mirror (`algorithms/token-bucket.js`) used by unit tests and Policy Impact Preview.
3. Omit replica IDs and config versions from Redis keys so quotas remain shared across replicas and rollouts.
4. Default to `FAIL_CLOSED` (`503 RATE_LIMITER_UNAVAILABLE`) on Redis outages; allow `FAIL_OPEN` only when explicitly configured with warning logs, metrics, and a degraded response header.
5. Never blindly retry ambiguous Redis timeouts; recover only from `NOSCRIPT`.

## Consequences

- Strong single-instance Redis atomicity across any number of gateway replicas.
- Clean parity between offline preview simulation and live Lua behavior.
- Async Redis failover / restart without persistence can temporarily reset buckets or trigger `FAIL_CLOSED` rejections (documented honestly).
