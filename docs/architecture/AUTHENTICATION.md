# GateForge — Authentication Architecture

Last updated: 2026-12-25

Implemented in `packages/authentication` (`@gateforge/authentication`) using `jose` and native `node:crypto`.

## 1. Unified `AuthContext` Contract

Every successful authentication path produces an immutable, frozen `AuthContext`:

```js
{
  authenticationType: 'JWT' | 'API_KEY',
  principalId: string,
  userId: string | null,
  tenantId: string,
  credentialId: string | null,
  roles: readonly string[],
  scopes: readonly string[],
  authenticatedAt: string, // ISO-8601
  expiresAt: string | null,
}
```

`AuthContext` is **never** constructed from client-supplied headers.

## 2. JWT Verification (`src/jwt/jwt-verifier.js`)

- Strict Bearer extraction (`^Bearer <header>.<payload>.<signature>$`).
- Protected header checked **only** to reject disallowed algorithms (`none`, unexpected `alg`) and token-supplied key URLs/keys (`jku`, `x5u`, `jwk`) before signature verification.
- Full signature + claim verification via `jose` `jwtVerify` with:
  - Explicit `allowedAlgorithms` (default `['RS256', 'ES256']`)
  - Exact `issuer` and `audience`
  - `exp` / `nbf` with bounded `clockToleranceSeconds` (default `30s`)
  - Trusted configured JWKS endpoint (`createRemoteJWKSet`) with bounded cache (`jwksCacheMaxAgeMs`), cooldown (`jwksCooldownMs`), and timeout (`jwksTimeoutMs`)
- Unknown-`kid` refresh budget (`maxUnknownKidRefreshesPerMinute`, default `5`) mitigates JWKS refresh amplification floods.
- Claims validated post-verification via Zod (`sub`, `tenant_id`, `roles`, `scopes`/`scope`, `exp`, optional `jti`).

## 3. API Key Lifecycle & Verification (`src/api-key/api-key-service.js`)

- Format: `gf_<12-hex-keyId>_<32-byte-base64url-secret>` generated via `node:crypto.randomBytes`.
- Stored strictly as **HMAC-SHA256 keyed digest** using configured pepper secret (`AUTH_API_KEY_HMAC_SECRET`).
- Constant-time comparison via `node:crypto.timingSafeEqual`.
- Raw secret returned **only once** at `createKey()` / `rotateKey()`. List/metadata endpoints omit both raw keys and digests.
- Supports expiration, revocation, rotation (immediately revoking previous key unless a future grace mechanism is added), tenant association, roles, scopes, and lifecycle audit callbacks (`api_key.created`, `api_key.revoked`, `api_key.rotated`).
- Bounded TTL local cache (`cacheTtlMs`, default `30s`) avoids per-request DB lookups.

### Caching & Revocation Semantics (Honest Guarantee)

- On the replica where `revokeKey()` / `rotateKey()` runs, cache eviction is immediate.
- Across multiple gateway replicas, revocation becomes effective within **at most `cacheTtlMs`** unless paired with Redis Pub/Sub invalidation (planned with distributed control-plane rollout in Phase 8). GateForge does **not** claim instant global revocation without a verified invalidation channel.
