# GateForge — Authorization Architecture

Last updated: 2026-12-25

## 1. Pure Deterministic Authorizer (`src/authorization/authorizer.js`)

`authorizeRequest(policy, authContext)` runs identically inside:

- The live gateway (`apps/gateway/src/app.js`)
- Policy Impact Preview (`packages/policy-core/src/evaluator.js`)

### Authentication Modes (`AuthMode`)

| Mode             | Behavior                                            |
| ---------------- | --------------------------------------------------- |
| `PUBLIC`         | Allows unauthenticated or authenticated requests    |
| `JWT`            | Requires verified `JWT` `AuthContext` (`401` else)  |
| `API_KEY`        | Requires verified `API_KEY` `AuthContext` (`401`)   |
| `JWT_OR_API_KEY` | Accepts either verified mechanism (`401` if absent) |

### Default-Deny & Evaluation Order

1. Missing/undefined policy → `DENY 403 MISSING_AUTH_POLICY`
2. `PUBLIC` → `ALLOW 200`
3. Missing `authContext` → `DENY 401 AUTH_REQUIRED`
4. Mode mismatch (`JWT` vs `API_KEY`) → `DENY 401`
5. Tenant allowlist (`allowedTenants` non-empty) mismatch → `DENY 403 TENANT_FORBIDDEN`
6. Role check (`requiredRoles` non-empty — any match) failure → `DENY 403 ROLE_FORBIDDEN`
7. Scope check (`requiredScopes` non-empty — all required) failure → `DENY 403 SCOPE_FORBIDDEN`
8. Otherwise → `ALLOW 200 AUTHORIZED`

Denied requests (`401`/`403`) return immediately and are **never** forwarded to upstream services.

## 2. Trusted Identity Forwarding (`src/identity/identity-headers.js`)

- Client-supplied `x-gateforge-tenant-id`, `x-gateforge-user-id`, `x-gateforge-principal`, `x-gateforge-roles`, `x-gateforge-scopes`, `x-gateforge-auth-type`, and `x-gateforge-internal-*` headers are **always** stripped.
- Only headers explicitly listed in `policy.forwardedHeaders` are injected from the verified `AuthContext`.

## 3. Trust Boundary Warning

Gateway authorization protects route-level access. It does **not** replace downstream business-resource authorization (e.g., verifying that `user-1` owns order `42` inside `order-service`). Upstream services must sit on an isolated network (e.g., `gateforge_internal`) unreachable directly from untrusted clients.

## 4. Policy Impact Preview Parity

`compareAuthorizationImpact()` in `@gateforge/policy-core` uses the exact same `authorizeRequest()` function with synthetic verified `AuthContext` fixtures and detects:

- `AUTH_POLICY_REMOVED`
- `PROTECTED_BECAME_PUBLIC`
- `AUTH_MODE_WEAKENED`
- `REQUIRED_ROLE_REMOVED`
- `REQUIRED_SCOPE_REMOVED`
- `TENANT_ISOLATION_REMOVED` / `TENANT_ALLOWLIST_EXPANDED`
- `AUTH_BYPASS` & `MANDATORY_EXPECTATION_FAILED`

Offline preview evaluates authorization rules deterministically; it does **not** verify live cryptographic JWT signatures or live IdP JWKS connectivity (verified by real integration tests).
