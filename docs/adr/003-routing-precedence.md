# ADR 003: Deterministic Routing Precedence & Conflict Rejection

- **Status**: Accepted
- **Date**: 2026-12-25

## Context

Ambiguous route ordering causes subtle security regressions (for example, a broad wildcard route shadowing a narrower protected route). Relying on configuration array insertion order hides collisions until traffic hits production.

## Decision

1. Sort routes deterministically at snapshot compile time:
   1. Explicit numeric `priority` (descending)
   2. Match type rank: `exact` (4) > `param` (3) > `prefix` (2) > `wildcard` (1)
   3. Static segment count (descending)
   4. Normalized pattern length (descending)
2. Reject duplicate route IDs and ambiguous conflicts where two enabled routes share `(host, method, priority, matchType, normalizedPattern)` (with `:param` names normalized to `:_`).
3. Evaluate both host-specific and wildcard `*` host buckets together so explicit `priority` behaves identically regardless of insertion order.
4. Return `405 Method Not Allowed` with a sorted `Allow` header when a path matches enabled route(s) for different HTTP methods.
5. Share `@gateforge/routing` directly with `@gateforge/policy-core` so Policy Impact Preview and live routing never diverge.

## Consequences

- Invalid or ambiguous routing tables fail fast before snapshot activation instead of silently shadowing routes.
- Operators must explicitly assign distinct `priority` values when intentionally overlapping routes.
