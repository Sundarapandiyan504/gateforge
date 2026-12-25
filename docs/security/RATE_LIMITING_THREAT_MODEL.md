# GateForge — Rate Limiting Threat Model

Last updated: 2026-12-25

| Threat                                                   | Severity | Mitigation                                                                                                         | Status                                                            |
| -------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Quota bypass by switching gateway replicas               | Critical | Shared Redis Lua token bucket; replica ID excluded from keys                                                       | Implemented & verified (local HTTP); real Redis blocked on Colima |
| Race condition under concurrent bursts                   | Critical | Atomic single-script Redis `EVALSHA` using server `TIME`                                                           | Implemented; Testcontainers test written (blocked on Colima)      |
| Quota reset during config rollouts                       | High     | Config version & activation epoch excluded from Redis keys                                                         | Implemented & tested                                              |
| Floating-point refill drift                              | Medium   | Integer micro-token scaling (`TOKEN_SCALE = 1000`) + remainder preservation                                        | Implemented & tested                                              |
| Silent unlimited access on Redis outage                  | Critical | `FAIL_CLOSED` default (`503 RATE_LIMITER_UNAVAILABLE`); `FAIL_OPEN` explicit opt-in with warning + metric + header | Implemented & tested                                              |
| Double token consumption on timeout retry                | Medium   | No blind retry on ambiguous timeouts; reload+retry strictly on `NOSCRIPT`                                          | Implemented & tested                                              |
| Key spoofing via client headers                          | Critical | Quota keys derived strictly from verified `AuthContext` (`tenantId`, `userId`, `credentialId`)                     | Implemented & tested                                              |
| Sensitive data / unbounded cardinality in keys & metrics | High     | SHA-256 truncated segments in keys; bounded metric labels (`policyId`, `scope`, `decision`, `reason`)              | Implemented & tested                                              |
| Unintended policy weakening in rollout                   | High     | `compareRateLimitImpact()` detects removed/disabled/widened/fail-open policies in Policy Impact Preview            | Implemented & tested                                              |
