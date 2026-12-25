# GateForge — Routing Engine Architecture

Last updated: 2026-12-25

Implemented in `packages/routing` (`@gateforge/routing`) with shared pure evaluation wrappers in `packages/policy-core`.

## 1. Request Target Canonicalization (`src/path.js`)

Before matching or forwarding, `canonicalizeRequestTarget(rawUrl)` validates and normalizes the raw HTTP request target so routing and upstream forwarding always see the exact same canonical path.

### Rejected Forms (HTTP 400)

- Empty target or target not starting with `/` (blocks absolute-form SSRF targets and `*`)
- ASCII control characters (`0x00–0x1F`, `0x7F`), backslashes `\`, or fragments `#`
- Malformed percent encoding (e.g., `/orders/%E0%A4%A`)
- Encoded path separators or null bytes (`%2f`, `%2F`, `%5c`, `%5C`, `%00`)
- Raw or percent-encoded dot-segments (`.` or `..`, including `%2e` / `%2E`)
- Duplicate consecutive slashes (`//`)

Trailing slashes are stripped consistently except for root `/`. Query strings are preserved verbatim and forwarded unchanged.

## 2. Deterministic Route Precedence (`src/compiler.js`)

Routes are sorted at snapshot compile time (zero per-request sorting or DB queries) using:

1. **Explicit `priority`** (descending integer `-10000..10000`)
2. **Match type rank**: `exact` (4) > `param` (3) > `prefix` (2) > `wildcard` (1)
3. **Static segment count** (descending)
4. **Normalized pattern length** (descending)

## 3. Conflict Detection & Compilation

`compileRouteIndex()` rejects at load time:

- Duplicate route `id`
- Unknown or disabled `upstreamId` referenced by an enabled route
- Invalid path pattern for the chosen `matchType` (e.g., `*` in `exact`/`param`, wildcard not ending in `/*`)
- Ambiguous conflict: two enabled routes sharing `(host, method, priority, matchType, normalizedPattern)` (with param names normalized to `:_`)

Exact routes are indexed in `exactByHostPath` (`Map<string, readonly CompiledRoute[]>`) keyed by `${host}\0${canonicalPath}`; parameterized, prefix, and wildcard routes are stored pre-sorted per host (and `*` fallback).

## 4. Immutable Snapshots (`src/snapshot.js`)

`SnapshotManager.replace(rawConfig)`:

1. Validates against `gatewaySnapshotConfigSchema` (Zod)
2. Validates every upstream destination (SSRF + `allowedUpstreamOrigins`)
3. Compiles immutable route index (`Object.freeze`)
4. Computes canonical SHA-256 digest (`computeCanonicalDigest`)
5. Atomically swaps `#current` reference only after all steps succeed

If validation or compilation fails, the previous valid snapshot remains active. Each incoming request pins `snapshotManager.getCurrent()` once for its full lifetime.

## 5. Parity With Phase 0 PoC

`@gateforge/policy-core` adapts Phase 0 PoC configs (`adaptPocConfigToSnapshot`) onto `@gateforge/routing` directly. `packages/policy-core/tests/parity.test.js` verifies identical `routeId` and `upstreamId` resolution across all 5 PoC configs and 7 fixtures.
