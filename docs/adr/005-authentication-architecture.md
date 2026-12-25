# ADR 005: Shared Authentication & Authorization Architecture

- **Status**: Accepted
- **Date**: 2026-12-25

## Context

GateForge needs standards-based JWT verification, secure API key management, tenant isolation, and route-level authorization without duplicating policy logic between the live data plane and Policy Impact Preview.

## Decision

1. Use `jose` for JWT/JWKS verification with strict asymmetric algorithm allowlists (`RS256`, `ES256`), bounded JWKS cache/timeouts, unknown-`kid` refresh budgets, and strict rejection of token-supplied key URLs/keys.
2. Use native `node:crypto` (`randomBytes`, `createHmac`, `timingSafeEqual`) for API key generation, keyed HMAC-SHA256 digest storage, and constant-time comparison. Never store or list raw API keys.
3. Introduce a unified immutable `AuthContext` contract shared across gateway middleware, authorization, Policy Impact Preview, observability, and future distributed rate limiting.
4. Implement `authorizeRequest()` as a pure, zero-I/O, default-deny function reused identically by `apps/gateway` and `packages/policy-core`.
5. Strip all client-supplied `x-gateforge-*` identity headers and forward only explicitly allowlisted claims per route policy.

## Consequences

- Zero custom cryptography.
- Impossible for preview and live route authorization rules to drift silently.
- Multi-replica API key revocation has bounded staleness (`cacheTtlMs`) until Phase 8 wires Pub/Sub cache invalidation.
