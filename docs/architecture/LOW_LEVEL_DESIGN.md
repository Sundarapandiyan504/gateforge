# GateForge — Low-Level Design

Last updated: 2026-12-25

## 1. Canonical Configuration Digest & Snapshot Model

Every published configuration snapshot is validated with Zod, canonicalized by recursively sorting object keys (preserving array order), serialized with `JSON.stringify`, and hashed with `node:crypto` SHA-256 (`hex`).

```js
/**
 * @typedef {object} CompiledSnapshot
 * @property {string} configVersionId
 * @property {number} epoch
 * @property {string} digest
 * @property {number} loadedAtMs
 * @property {number} maxStalenessMs
 * @property {import('../routing/index.js').CompiledRouteIndex} routeIndex
 * @property {Readonly<Record<string, UpstreamPoolState>>} pools
 * @property {Readonly<Record<string, RateLimitPolicy>>} rateLimits
 */
```

- **Atomic swap**: `SnapshotManager` holds `/** @type {CompiledSnapshot | null} */ #current`. A new snapshot is only assigned to `#current` _after_ digest verification, Zod schema validation, route conflict validation, and full route-index compilation succeed.
- **Request lifetime pin**: Fastify `onRequest` attaches `request.snapshot = snapshotManager.getCurrent()` once; downstream hooks read only `request.snapshot`.

## 2. Routing Engine (`packages/routing`)

- **Canonical path validation**:
  - Must start with `/`; decode percent-encoding once; reject invalid encodings (`400`), double slashes `//`, backslashes `\`, null bytes `\0`, dot-segments (`..`, `.`), and control chars.
  - Strip trailing slash except for root `/`.
- **Route match types & deterministic priority**:
  - Explicit numeric `priority` descending; tie-break by specificity: `exact` > `param` > `prefix` > controlled wildcard.
  - Route conflict detection rejects identical `(host, method, priority, canonicalPattern)` tuples during validation and compilation.
- **Compiled lookup**:
  - Exact routes indexed in `Map<string, CompiledRoute>` keyed by `${host}\0${method}\0${path}` for `O(1)` lookup.
  - Parameterized and prefix routes stored in pre-sorted arrays partitioned by `(host, method)`.

## 3. Authentication & Header Sanitization (`packages/authentication`)

- **JWT**: `jose` `jwtVerify` with `createRemoteJWKSet` (bounded cache TTL & cooldown), pinned `algorithms` (e.g., `['RS256', 'ES256']`, never `'none'` or HS/RS confusion), strict `issuer`, `audience`, and `exp`/`nbf` validation.
- **API keys**: Generated with `node:crypto.randomBytes(32)` using prefix `gf_live_<keyId>_<secret>`. Stored as HMAC-SHA256 / SHA-256 keyed digest with constant-time comparison (`crypto.timingSafeEqual`). Supports expiration, rotation (overlapping active keys), tenant binding, and immediate revocation.
- **Identity header sanitization**: Strip incoming client headers (`x-gateforge-tenant-id`, `x-gateforge-user-id`, `x-gateforge-roles`, `x-gateforge-scopes`, `x-gateforge-auth-type`) **before** injecting verified identity claims for upstream forwarding.

## 4. Distributed Rate Limiting (`packages/rate-limiter`)

- **Key schema**: `gf:rl:{tenantId}:{principal}:{routeId}:{policyGeneration}`
  - Keeping `policyGeneration` separate from `configVersion` prevents unrelated route rollouts from resetting or multiplying active quotas!
- **Single-round-trip Lua script** (using Redis `TIME` as authoritative clock):
  1. Read `tokens`, `last_refill_ms` from hash.
  2. Read current server time via `redis.call('TIME')`.
  3. Compute `refilled = math.min(capacity, tokens + elapsed_s * refill_rate)`.
  4. If `refilled >= cost`: decrement, update hash, set `PEXPIRE` to idle TTL (`ceil(capacity / refill_rate * 2000)` ms, bounded), return `{1, floor(remaining), 0}`.
  5. Else: compute `retry_after_ms`, return `{0, floor(refilled), retry_after_ms}`.
- **Redis outage handling**: Bounded command timeout (`commandTimeout`), controlled reconnection backoff, and explicit route `outagePolicy`:
  - `fail_closed` (default for protected routes): return `503 Service Unavailable`.
  - `fail_open` (explicitly opt-in for approved low-risk public routes): allow while incrementing `gateforge_ratelimit_fail_open_total` metric and logging warning.

## 5. Load Balancing, Health Checks & Circuit Breaker (`packages/load-balancer`, `packages/resilience`)

- **Weighted round-robin**: Smooth weighted round-robin over healthy targets only; falls back to `503` if pool has zero eligible targets.
- **Health checks**: Periodic active probes with bounded concurrency + passive failure tracking; separate `unhealthyThreshold` and `healthyThreshold` to prevent flapping.
- **Circuit breaker** per upstream target:
  - `CLOSED` → `OPEN` when failure rate/count exceeds threshold within rolling window.
  - `OPEN` → `HALF_OPEN` after `recoveryTimeoutMs`.
  - `HALF_OPEN`: allow at most `halfOpenMaxProbes` concurrent probes; consecutive successes close the circuit, any failure reopens it.
- **Retry policy**:
  - Allowed only for safe/idempotent methods (`GET`, `HEAD`, `OPTIONS`, or explicitly idempotent routes with replayable body).
  - Never retry `POST` by default; never retry once downstream response headers/bytes have started.
  - Exponential backoff with jitter, bounded by overall request deadline.
- **Error mapping**: Upstream broken/invalid response → `502`; no healthy targets / open circuit / limiter outage (fail-closed) → `503`; connect or total deadline exceeded → `504`.

## 6. PostgreSQL Schema (`packages/database` + `migrations/`)

Decision: Store immutable versioned policy documents as `JSONB` snapshots in `config_versions` alongside relational metadata columns (`tenant_id`, `version`, `digest`, `state`, `parent_version_id`) and relational governance tables. Rationale: Policy snapshots are read/written atomically as immutable whole units for digest integrity and rollout; relational metadata enables fast indexing, uniqueness constraints, foreign keys, and tenant-scoped queries without brittle cross-table joins.

Tables:

- `tenants` (`id`, `slug`, `name`, `status`, `created_at`)
- `config_versions` (`id`, `tenant_id`, `version`, `state`, `digest`, `payload_jsonb`, `created_by`, `created_at`, `UNIQUE(tenant_id, version)`)
- `fixture_suites` (`id`, `tenant_id`, `name`, `version`, `digest`, `fixtures_jsonb`, `created_at`, `UNIQUE(tenant_id, name, version)`)
- `test_runs` (`id`, `tenant_id`, `base_version_id`, `candidate_version_id`, `fixture_suite_id`, `base_digest`, `candidate_digest`, `fixture_digest`, `engine_version`, `status`, `summary_jsonb`, `report_jsonb`, `created_at`)
- `config_approvals` (`id`, `tenant_id`, `config_version_id`, `config_digest`, `test_run_id`, `evidence_digest`, `approved_by`, `comment`, `created_at`)
- `active_configurations` (`tenant_id` PK, `config_version_id`, `epoch`, `digest`, `updated_at`)
- `activations` (`id`, `tenant_id`, `config_version_id`, `previous_version_id`, `expected_prior_epoch`, `new_epoch`, `config_digest`, `evidence_digest`, `action` [`activate`|`rollback`], `state`, `actor`, `created_at`)
- `replica_acks` (`id`, `activation_id`, `replica_id`, `applied_epoch`, `status`, `error_message`, `acked_at`, `UNIQUE(activation_id, replica_id)`)
- `audit_events` (`id`, `tenant_id`, `actor`, `action`, `resource_type`, `resource_id`, `metadata_jsonb`, `created_at`)
- `api_keys` (added in Phase 3/6: `id`, `tenant_id`, `key_prefix`, `key_hash`, `roles_jsonb`, `scopes_jsonb`, `expires_at`, `revoked_at`, `created_at`)

## 7. Control-Plane REST APIs

```text
POST /v1/config/versions
GET  /v1/config/versions
GET  /v1/config/versions/:id
POST /v1/config/:id/validate
POST /v1/config/:id/preview
POST /v1/config/:id/approve
POST /v1/config/:id/activate
POST /v1/config/rollback
GET  /v1/activations/:id
GET  /v1/audit-events
```

All endpoints require authentication, tenant-scoped authorization, Zod input validation, cursor/offset pagination on list endpoints, and standardized error envelopes (`{ error: { code, message, correlationId, details } }`).

## 8. Observability Naming & Cardinality Limits

- Metric prefix: `gateforge_`
- Bounded labels only: `method`, `route_id` (not raw path), `status_class`, `upstream_pool`, `decision`, `breaker_state`, `outage_mode`.
- Never use `user_id`, `tenant_id` (if unbounded), `api_key`, tokens, or raw URLs as Prometheus labels.
- Pino redaction paths: `req.headers.authorization`, `req.headers["x-api-key"]`, `*.secret`, `*.token`, `*.password`, `*.apiKey`.
