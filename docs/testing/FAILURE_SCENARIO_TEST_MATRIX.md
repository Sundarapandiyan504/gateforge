# GateForge — Failure Scenario Test Matrix (Phase 6.1)

Last updated: 2026-12-25

| Scenario                                    | Expected Behavior                    | Automated Test                                        | Current Status                          |
| ------------------------------------------- | ------------------------------------ | ----------------------------------------------------- | --------------------------------------- |
| Upstream instance fails                     | Healthy alternative selected         | `tests/proxy/gateway-runtime-resilience.test.js`      | **PASS** (real HTTP)                    |
| All upstreams fail                          | Controlled HTTP `503`                | `tests/proxy/gateway-runtime-resilience.test.js`      | **PASS** (real HTTP)                    |
| Circuit breaker opens                       | Unhealthy instance excluded          | `tests/proxy/gateway-runtime-resilience.test.js`      | **PASS** (real HTTP)                    |
| Safe GET retry                              | Retried once; quota charged **once** | `tests/proxy/gateway-runtime-resilience.test.js`      | **PASS** (real HTTP)                    |
| Non-idempotent POST fails                   | No unsafe retry                      | `tests/proxy/gateway-runtime-resilience.test.js`      | **PASS** (real HTTP)                    |
| Request deadline expires                    | HTTP `504`                           | `tests/proxy/reverse-proxy.test.js`                   | **PASS** (real HTTP)                    |
| Two replicas update same revision           | 1 succeeds, 1 gets `409`             | `tests/integration/control-plane.integration.test.js` | **BLOCKED (Colima)**                    |
| Redis unavailable (`FAIL_CLOSED`)           | HTTP `503 RATE_LIMITER_UNAVAILABLE`  | `tests/proxy/rate-limit-gateway.test.js`              | **PASS** (HTTP); real Redis **BLOCKED** |
| Redis Lua 1,000 concurrent (cap 100)        | Exactly 100 allowed, 900 rejected    | `tests/integration/rate-limiter.integration.test.js`  | **BLOCKED (Colima)**                    |
| PostgreSQL migrations + restart persistence | Data retained, FKs enforced          | `tests/integration/control-plane.integration.test.js` | **BLOCKED (Colima)**                    |
| Unauthorized tenant access                  | HTTP `403`                           | `apps/control-api/tests/control-plane-api.test.js`    | **PASS** (Fastify inject)               |
