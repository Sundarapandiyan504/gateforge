# GateForge — Phase 12 Verification Report (Benchmarking & Differentiation)

Date: 2026-12-25

## 1. Executive Summary

Phase 12 executed reproducible **GateForge internal scalability**, **container resource footprint**, and **Policy Impact Preview safety dataset** benchmarks on the live Colima stack, preserving raw artifacts in `benchmarks/results/raw/phase12-1798214553005.json`.

**Competitor runtime benchmarks (Kong, Apache APISIX, Envoy) were NOT executed** on this 4 GB Colima VM and are explicitly marked `NOT_EXECUTED` — no comparative latency or throughput superiority claims are made.

## 2. Environment

- Host / VM: Intel Mac `x86_64`, Colima VM (`4 CPUs`, `4 GB RAM`, `20 GB disk`), Docker Engine `29.5.2`
- Runtime: Node.js `v24.17.0`
- Script: `node benchmarks/scripts/phase12-bench.js`

## 3. Single-Replica vs Two-Replica Scalability (3 × 500 req, concurrency 25)

| Mode                                     | Avg RPS | Scaling Factor | Note                                       |
| ---------------------------------------- | ------: | -------------: | ------------------------------------------ |
| Single replica (`gateway-1`)             |   `622` |         `1.00` | Baseline                                   |
| Two replicas (`gateway-1` + `gateway-2`) |   `686` |         `1.10` | Client/single-VM-bound at concurrency `25` |

## 4. Container Resource Footprint (`docker stats --no-stream`)

| Container                 |   CPU % | Memory                  |
| ------------------------- | ------: | ----------------------- |
| `gateforge-gateway-1-1`   | `0.95%` | `50.43 MiB / 3.822 GiB` |
| `gateforge-gateway-2-1`   | `1.08%` | `44.39 MiB / 3.822 GiB` |
| `gateforge-control-api-1` | `1.43%` | `40.75 MiB / 3.822 GiB` |

## 5. Policy Impact Preview Safety Dataset (10 Labeled Cases)

- **Known regressions**: `8` (`auth-bypass`, `role-removed`, `scope-removed`, `cross-tenant`, `quota-weakened`, `fail-mode-weakened`, `unsafe-retry`, `route-shadowed`)
- **Safe changes**: `2` (`safe-new-route`, `safe-approved-quota`)
- **Observed**: `TP=8`, `FP=0`, `FN=0`, `TN=2`
- **Precision**: `1.000`
- **Recall**: `1.000`
- **Production side effects**: `0` upstream requests, `0` Redis mutations

## 6. Competitor Runtime Status & Remaining Limitations

- Kong Gateway, Apache APISIX, Envoy Proxy: **`NOT_EXECUTED`** (deferred to dedicated multi-container benchmark host).
- `k6` 30-minute soak benchmark: **`NOT_EXECUTED`** (`k6` not installed on this host).

**Decision: GO — Ready for owner review before starting Phase 13 (CI/CD & Open-Source Release Polish).**
