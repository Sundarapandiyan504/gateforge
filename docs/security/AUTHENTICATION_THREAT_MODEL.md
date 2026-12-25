# GateForge — Authentication & Authorization Threat Model

Last updated: 2026-12-25

| Threat                                      | Severity | Mitigation                                                                                                            | Status               |
| ------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Algorithm confusion / `alg: none`           | Critical | Explicit `allowedAlgorithms` allowlist (`RS256`, `ES256`), `none` forbidden in config & header check                  | Implemented & tested |
| Malicious `jku` / `x5u` / `jwk` header SSRF | Critical | Reject any token containing `jku`, `x5u`, or `jwk` protected header; only configured JWKS URL used                    | Implemented & tested |
| JWKS refresh DoS via random unknown `kid`   | High     | `cooldownDuration` + rolling-minute `maxUnknownKidRefreshesPerMinute` budget                                          | Implemented & tested |
| Forged internal identity headers            | Critical | Always strip all `x-gateforge-*` identity headers before injecting allowlisted verified claims                        | Implemented & tested |
| API key database leak / timing side channel | Critical | Keyed HMAC-SHA256 digest only; `crypto.timingSafeEqual`; raw secret shown once at create/rotate                       | Implemented & tested |
| Stale revoked API key across replicas       | High     | Bounded `cacheTtlMs` (`30s`); local immediate eviction; distributed Pub/Sub invalidation deferred to Phase 8          | Documented & bounded |
| Missing/misconfigured route auth policy     | Critical | Default-deny (`403`) whenever `auth` option is active and route policy is missing                                     | Implemented & tested |
| Downstream IDOR / bypass                    | High     | Documented boundary: upstreams isolated on `gateforge_internal`; downstream enforces object ownership                 | Documented           |
| DNS rebinding / IPv4-mapped IPv6 SSRF       | Critical | `createSafeDnsLookup` at socket connect time + IPv6/IPv4-mapped classification + metadata IP hard-block               | Implemented & tested |
| Preview vs. live auth drift                 | High     | Single shared `authorizeRequest()` function in `@gateforge/authentication` imported by both gateway and `policy-core` | Implemented & tested |

## Known Remaining Risks

- Distributed API-key revocation currently relies on bounded TTL expiration across multiple replicas until Redis Pub/Sub invalidation is wired (Phase 8).
- PostgreSQL-backed `ApiKeyStore` adapter will be connected in Phase 6 alongside the `api_keys` migration and control-plane management APIs.
