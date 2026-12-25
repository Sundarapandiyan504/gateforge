# GateForge — Product Differentiation & Phase 0 PoC Results

Last updated: 2026-12-25

## 1. Differentiating Workflow: Policy Impact Preview

GateForge differentiates through an integrated, **low-glue-code pre-activation safety workflow** rather than trying to out-perform native proxies or claiming policy simulation is brand new:

1. **One shared deterministic evaluator** (`packages/policy-core`, prototyped in `poc/src/evaluator.js`) evaluates route priority matching, auth/RBAC, simulated quota/outage behavior, and retry eligibility identically for offline preview, CLI CI gates, and live gateway decision logic.
2. **Behavioral base-vs-candidate diff** reports exact affected synthetic requests, not just raw JSON/YAML field diffs.
3. **Structured regression classification** flags:
   - `AUTH_BYPASS` (previously denied request becomes `ALLOW`)
   - `ROUTE_CHANGED` (request maps to a different upstream pool)
   - `QUOTA_WEAKENED` (burst raised, refill raised, policy removed, or `fail_closed` weakened to `fail_open`)
   - `RETRY_UNSAFE` (unsafe `POST` retries enabled/increased)
   - `MANDATORY_EXPECTATION_FAILED` (fixture expectation violated)
4. **Evidence-bound activation**: Approval and activation bind to canonical SHA-256 digests of the base config, candidate config, fixture suite, and engine version — preventing stale approvals or unverified edits from going live.
5. **Preview isolation**: Offline preview triggers **zero** upstream HTTP requests and mutates **zero** live Redis quota counters. Targeted real-HTTP parity tests run separately against disposable instances.

## 2. Three Seeded Configuration Regressions (Phase 0 PoC)

Implemented in `poc/` using zero-dependency native ES Module JavaScript (`.js` + JSDoc):

1. **Regression 1 — Protected endpoint becomes publicly accessible (`candidate-auth-regression.json`)**: `GET /orders/:id` auth changed from `required` (`roles: ['admin', 'support']`) to `public`.
2. **Regression 2 — Existing request routed to wrong upstream (`candidate-route-regression.json`)**: Higher-priority `GET /orders/*` wildcard (`priority: 400`) shadows `GET /orders/:id` and `GET /orders/admin/audit`, routing protected traffic to `public-catalog-pool` as `public`.
3. **Regression 3 — Rate-limiting policy unintentionally weakened (`candidate-quota-regression.json`)**: `orders-standard` burst raised `5 -> 500`, refill raised `2/s -> 100/s`, and `outagePolicy` changed from `fail_closed -> fail_open`.
4. **Control — Safe candidate (`candidate-safe.json`)**: Adds non-overlapping public `GET /catalog/featured` (`priority: 150`).

## 3. Actual Measured PoC Output (Node.js `v24.17.0`)

Commands executed directly without compilation or external dependencies:

```bash
node poc/src/run-preview.js
node poc/src/baseline-harness.js
```

### Offline Policy Impact Preview (`poc/src/run-preview.js`)

| Candidate                | Fixtures Passed |                                                          Regressions Flagged | Upstream Calls |  Measured Latency | Activation Decision |
| ------------------------ | --------------: | ---------------------------------------------------------------------------: | -------------: | ----------------: | ------------------- |
| `1.1.0-auth-regression`  |             5/7 |                      4 (`2x AUTH_BYPASS`, `2x MANDATORY_EXPECTATION_FAILED`) |              0 | `7.605 ms` (cold) | **BLOCKED**         |
| `1.1.0-route-regression` |             2/7 | 13 (`5x ROUTE_CHANGED`, `3x AUTH_BYPASS`, `5x MANDATORY_EXPECTATION_FAILED`) |              0 |        `1.269 ms` | **BLOCKED**         |
| `1.1.0-quota-regression` |             6/7 | 5 (`3x QUOTA_WEAKENED`, `1x AUTH_BYPASS`, `1x MANDATORY_EXPECTATION_FAILED`) |              0 |        `0.688 ms` | **BLOCKED**         |
| `1.1.0-safe`             |             7/7 |                                                                            0 |              0 |        `0.353 ms` | **ELIGIBLE**        |

### Local HTTP Request Test Harness Baseline (`poc/src/baseline-harness.js`)

| Candidate                |       Failures Caught | Upstream Calls | Measured Latency (boot + HTTP) | Silent Quota Weakening (`burst`/`refill`) Caught? |
| ------------------------ | --------------------: | -------------: | -----------------------------: | ------------------------------------------------- |
| `1.1.0-auth-regression`  |                   2/7 |              6 |                    `75.170 ms` | N/A                                               |
| `1.1.0-route-regression` |                   5/7 |              7 |                    `28.565 ms` | N/A                                               |
| `1.1.0-quota-regression` | 1/7 (`503->200` only) |              5 |                    `18.278 ms` | **NO** (missed `burst 5->500`, `refill 2->100`)   |
| `1.1.0-safe`             |                   0/7 |              4 |                    `15.926 ms` | N/A                                               |

### Code Footprint (Measured via `wc -l`)

| File                          | Lines | Purpose                                                                      |
| ----------------------------- | ----: | ---------------------------------------------------------------------------- |
| `poc/src/evaluator.js`        |   321 | Pure shared policy evaluator + canonical SHA-256 digest + path normalization |
| `poc/src/diff.js`             |   204 | Base-vs-candidate diff + regression classifier                               |
| `poc/src/run-preview.js`      |    70 | Offline CLI runner                                                           |
| `poc/src/baseline-harness.js` |   153 | Local `node:http` harness baseline                                           |

### Observed Practical Difference

- In this PoC, offline preview executed in **`0.353–1.269 ms` warm (`7.605 ms` cold)** vs **`15.926–75.170 ms`** for the single-process HTTP harness — and crucially ran **without binding a local port** (inside the restricted sandbox, `baseline-harness.js` failed with `connect EPERM 127.0.0.1` while `run-preview.js` succeeded).
- Offline preview caught **silent policy weakening** (`burst: 5 -> 500`, `refillPerSecond: 2 -> 100`) that status-code-only HTTP fixture assertions missed.

### Important Caveats & Limitations

1. **Not yet a Kong/APISIX comparison**: Because Docker is not installed on this machine, `baseline-harness.js` is a minimal single-process `node:http` simulation — **not** Kong + decK or Apache APISIX with Redis. Full multi-container Kong/APISIX + Hurl/k6 comparisons are deferred to Phase 12.
2. **Offline parity limits**: Pure evaluation cannot prove real TCP streaming, backpressure, JWKS network fetches, Redis Lua concurrency, or upstream crash recovery. Real HTTP integration tests remain mandatory.
3. **Single-developer PoC sample**: Timing numbers are single-run observations on Node.js `v24.17.0` with 7 fixtures; repeated statistical trials belong in Phase 12.

## 4. Phase 0 Decision: GO (Focused Scope)

Proceed with building **GateForge** as an open-source, policy-safety-first distributed API gateway targeting small Node.js SaaS teams. Keep explicit honesty in positioning: optimize for **configuration change safety and low integration effort**, not raw proxy throughput against C/C++/Rust/LuaJIT gateways. If Phase 12 benchmarks show that Kong/decK + a standalone preview CLI achieves the same safety with less operational burden, `packages/policy-core` and `packages/preview-cli` are intentionally decoupled so they can be pivoted into a standalone tool.
