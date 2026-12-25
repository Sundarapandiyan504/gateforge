# GateForge — Competitor Analysis

Last updated: 2026-12-25

## 1. Purpose

This document compares **GateForge** against established API gateways, proxies, policy engines, and testing tools. It identifies genuine capability overlap honestly — GateForge does **not** claim that policy testing, configuration diffing, or gateway safety workflows are absent from existing tools. Instead, it evaluates where GateForge offers a focused, lower-glue-code workflow for small SaaS teams.

## 2. Evaluated Products (Versions & Licenses)

| Tool                                   | Primary Role                                           | Observed Release Line                                | OSS License / Model                          |
| -------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------- | -------------------------------------------- |
| **Kong Gateway + decK**                | Full-featured API gateway + declarative Config-as-Code | Kong `3.x` (e.g., `3.16`/`3.17`)                     | Apache-2.0 (OSS); Enterprise commercial      |
| **Apache APISIX**                      | Dynamic cloud-native API gateway (OpenResty/Lua)       | `3.x` (`3.20`/`3.21`)                                | Apache-2.0                                   |
| **NGINX / NGINX Plus**                 | High-performance HTTP reverse proxy / gateway          | OSS `1.30.x` stable / `1.31.x` mainline; Plus `R33+` | 2-clause BSD-like (OSS); Plus commercial     |
| **Envoy Proxy / Envoy Gateway**        | L4/L7 proxy + Kubernetes Gateway API control plane     | Proxy `v1.40.x`; Gateway `v1.9.x`/`v1.10.x`          | Apache-2.0 (CNCF)                            |
| **Traefik Proxy**                      | Dynamic reverse proxy / ingress controller             | `v3.8.x`                                             | MIT (OSS); Traefik Hub commercial            |
| **Open Policy Agent (OPA) + Conftest** | General-purpose Policy-as-Code engine & config tester  | `v1.x`                                               | Apache-2.0 (CNCF)                            |
| **Cedar**                              | Analyzable fine-grained authorization policy language  | Active OSS (CNCF Sandbox)                            | Apache-2.0                                   |
| **Kyverno**                            | Kubernetes-native policy admission engine              | Active OSS (CNCF Graduated)                          | Apache-2.0                                   |
| **Hurl**                               | Plain-text HTTP request & assertion CLI (`libcurl`)    | Active OSS                                           | Apache-2.0                                   |
| **Bruno**                              | Offline-first, Git-native API client & CLI             | Active OSS core                                      | Fair-code / open-core (paid enterprise tier) |
| **Schemathesis**                       | Property-based API testing from OpenAPI/GraphQL/gRPC   | Active OSS                                           | MIT                                          |

## 3. Feature Comparison Matrix

Legend: **Native** = built-in OSS capability; **Plugin/Ext** = requires plugin, sidecar, or companion tool; **Enterprise** = commercial tier; **Custom** = requires team-maintained glue code or scripts; **MVP** = planned in GateForge MVP.

| Capability                                           | Kong + decK                           | Apache APISIX               | NGINX OSS                    | Envoy + EG                    | Traefik OSS            | OPA + Conftest                   | GateForge (MVP)                  |
| ---------------------------------------------------- | ------------------------------------- | --------------------------- | ---------------------------- | ----------------------------- | ---------------------- | -------------------------------- | -------------------------------- |
| Routing (host/method/path/param/prefix)              | Native                                | Native                      | Native                       | Native                        | Native                 | N/A                              | MVP                              |
| Authentication (JWT/JWKS, API keys)                  | Native                                | Native                      | Plugin/Ext (JWT Plus)        | Native                        | Plugin/Ext             | Policy input only                | MVP                              |
| Authorization (RBAC/scopes/tenant)                   | Plugin/Enterprise                     | Plugin/Ext                  | Custom / njs                 | Native / ext_authz            | Plugin/Ext             | Native (Rego)                    | MVP                              |
| Distributed rate limiting (Redis)                    | Enterprise (OSS local/basic)          | Native (`limit-*` Redis)    | Commercial / custom Lua      | Plugin/Ext (RLS gRPC + Redis) | Enterprise / plugin    | N/A                              | MVP (Lua token bucket)           |
| Load balancing (weighted RR)                         | Native                                | Native                      | Native                       | Native                        | Native                 | N/A                              | MVP                              |
| Active & passive health checks                       | Native                                | Native                      | Passive OSS; Active Plus     | Native                        | Active/Passive         | N/A                              | MVP                              |
| Circuit breakers                                     | Custom / Enterprise                   | Native (`api-breaker`)      | Commercial / limited passive | Native (outlier detection)    | Native                 | N/A                              | MVP                              |
| Immutable config versioning                          | Via Git + decK                        | Via etcd / Admin API        | Via Git + files              | Via K8s CRDs / xDS            | Via Git / providers    | Via bundles / Git                | MVP (PostgreSQL)                 |
| Static syntax/schema validation                      | Native (`deck file/gateway validate`) | Native (Admin API schema)   | Native (`nginx -t`)          | Native (PGV xDS / webhook)    | External schema linter | Native (`opa check`, `conftest`) | MVP (Zod + conflict checks)      |
| Declarative config diff                              | Native (`deck gateway diff`)          | Custom / Git diff           | `nginx -T` + diff            | `egctl` translate + diff      | Custom / Git diff      | Custom                           | MVP (digest + behavioral diff)   |
| Traffic mirroring                                    | Plugin / Enterprise                   | Native (`proxy-mirror`)     | Native (`mirror`)            | Native (shadowing)            | Native (mirroring)     | N/A                              | Deferred (offline preview first) |
| Offline policy unit/fixture testing                  | Custom                                | Custom                      | Custom (e.g. Gixy lint)      | Custom                        | Custom                 | Native (`opa test` / `conftest`) | MVP (shared evaluator)           |
| Behavioral request-decision diff (base vs candidate) | Custom harness                        | Custom harness              | Custom harness               | Custom harness                | Custom harness         | Custom harness                   | MVP (first-class)                |
| Evidence-bound approval gate                         | Custom CI                             | Custom CI                   | Custom CI                    | Custom CI                     | Custom CI              | Custom CI                        | MVP (digest-bound)               |
| Epoch activation & rollback                          | `deck sync` / Git revert              | Admin API / etcd            | File reload / revert         | xDS / K8s rollout undo        | Provider reload        | Bundle revision                  | MVP (CAS + acks + rollback)      |
| Operational complexity (small team)                  | Moderate (DB/DB-less + decK)          | Moderate (etcd + Admin API) | Low–Moderate                 | High (K8s + xDS + RLS)        | Low–Moderate           | Low (policy only)                | Low–Moderate (PG + Redis)        |

## 4. Key Findings & Overlap Assessment

1. **Syntactic diff != behavioral impact**: `deck gateway diff`, `nginx -T`, and Kubernetes CRD diffs show _what YAML/config fields changed_. They do not tell a developer which synthetic requests flip from `DENY(403)` to `ALLOW(200)`, get hijacked by a higher-priority wildcard route, or lose `fail_closed` quota protection.
2. **Traffic mirroring is not offline pre-deployment gating**: APISIX `proxy-mirror`, NGINX `mirror`, and Envoy shadowing duplicate live requests to a shadow target. That helps observe production traffic shapes but risks exposing real payloads or side effects and cannot block a bad config before deployment against mandatory security invariants.
3. **OPA / Cedar / Conftest already excel at policy testing**: OPA's `opa test`, decision logs, and Conftest prove that decoupled, offline-testable Policy-as-Code is a mature, proven pattern — not novel to GateForge. However, OPA does not bundle HTTP proxying, route priority matching, Redis rate limiting, circuit breaking, and rollout epoch gating into one gateway workflow.
4. **Hurl / Bruno / Schemathesis test live endpoints well**: These tools can catch status-code regressions _after_ spinning up a gateway instance and mock upstreams. However, status-code assertions alone easily miss silent policy weakening (for example, rate-limit `burst` increasing from `5` to `500` or `refillPerSecond` from `2` to `100` while requests still return `200`).
5. **Performance expectation**: Native C/C++/Rust/LuaJIT gateways (NGINX, Envoy, Kong, APISIX) will typically outperform a Node.js data plane on raw RPS and tail latency under extreme load. GateForge must **not** claim to be faster than native gateways unless equivalent benchmarks prove it.

## 5. Primary Documentation References

- Kong decK Gateway & Diff: https://developer.konghq.com/deck/gateway/ and https://developer.konghq.com/deck/gateway/diff/
- Kong decK Validate: https://developer.konghq.com/deck/reference/deck_file_validate/ and https://developer.konghq.com/deck/reference/deck_gateway_validate/
- Apache APISIX Admin API, `traffic-split`, `proxy-mirror`: https://apisix.apache.org/docs/apisix/latest/admin-api/ , https://apisix.apache.org/docs/apisix/latest/plugins/traffic-split/ , https://apisix.apache.org/docs/apisix/latest/plugins/proxy-mirror/
- Envoy Proxy & Envoy Gateway: https://www.envoyproxy.io/ and https://gateway.envoyproxy.io/
- NGINX Docs & `ngx_mgmt_module`: https://nginx.org/en/docs/
- Traefik Proxy: https://doc.traefik.io/traefik/
- Open Policy Agent & Decision Logs: https://www.openpolicyagent.org/docs/management-decision-logs
- Cedar Policy: https://www.cedarpolicy.com/
- Kyverno: https://kyverno.io/
- Hurl: https://hurl.dev/
- Bruno: https://www.usebruno.com/
- Schemathesis: https://schemathesis.io/
