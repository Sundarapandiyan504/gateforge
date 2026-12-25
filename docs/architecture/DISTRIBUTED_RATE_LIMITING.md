# GateForge — Distributed Rate Limiting Architecture

Last updated: 2026-12-25

Implemented in `packages/rate-limiter` (`@gateforge/rate-limiter`) using **Redis**, **ioredis**, and an atomic Lua token bucket (`src/scripts/token-bucket.lua`).

## 1. Request Lifecycle Position

1. Validate incoming request & headers
2. Pin immutable configuration snapshot
3. Match route
4. Authenticate request (`AuthContext`)
5. Authorize request (default-deny RBAC / scopes / tenant)
6. Resolve rate-limit policy from `route.policyRefs.rateLimit`
7. Build stable Redis key from **verified** `AuthContext` (never client-supplied identity headers)
8. Execute **one** atomic Redis `EVALSHA` token bucket script per request
9. Reject (`429` with `Retry-After`, or `503 RATE_LIMITER_UNAVAILABLE` on fail-closed outage) or forward upstream with `x-ratelimit-*` headers

Rejected requests (`401`, `403`, `429`, `503`) **never** reach upstream services.

## 2. Token Bucket Mathematics (Integer Micro-Tokens)

Both `scripts/token-bucket.lua` and the pure JS mirror `src/algorithms/token-bucket.js` scale tokens by `TOKEN_SCALE = 1000` (integer micro-tokens) to avoid floating-point drift across repeated refills.

- Authoritative clock: Redis `TIME` (`seconds * 1000 + floor(microseconds / 1000)`).
- Backward clock protection: `elapsed_ms = max(0, now_ms - last_refill_ms)`.
- Refill: `added = floor((elapsed_ms * refill_rate_scaled) / refill_interval_ms)`.
- Partial remainder preservation: `last_refill_ms` advances only by `floor((added * refill_interval_ms) / refill_rate_scaled)` unless the bucket hits capacity (where it resets to `now_ms`).
- Clamp defensively to `capacity_scaled` (protects when a policy's capacity is reduced during rollout).
- TTL: `clamp(full_refill_ms * 2, 1000ms, 86_400_000ms)`. After an idle bucket expires, recreating it full is mathematically equivalent to preserving it.

## 3. Outage Policies

| Mode          | Default?              | Behavior on Redis Error / Timeout                                                 |
| ------------- | --------------------- | --------------------------------------------------------------------------------- |
| `FAIL_CLOSED` | **Yes** (recommended) | Returns HTTP `503` with distinct code `RATE_LIMITER_UNAVAILABLE` (never `429`)    |
| `FAIL_OPEN`   | Explicit opt-in only  | Permits request, logs warning, increments fail-open metric, marks degraded header |

GateForge does **not** retry ambiguous timeouts on token consumption to avoid double-charging quota. Only `NOSCRIPT` (where Redis explicitly confirms the script did not execute) triggers a single reload + retry.

## 4. Redis Failover & State-Loss Limitations

- Redis standalone/async-replication failover can drop in-flight counter updates briefly.
- Under `FAIL_OPEN`, requests are explicitly **not** protected by the distributed rate limit until Redis recovers.
- All-replicas-shared consistency requires a reachable Redis instance; per-replica in-memory fallback is intentionally omitted so clients cannot bypass quotas by switching replicas.
