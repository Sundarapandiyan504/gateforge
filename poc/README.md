# GateForge Phase 0 — Policy Impact Preview Proof of Concept

This zero-dependency native ES Module JavaScript proof of concept validates GateForge's core differentiating workflow (**Policy Impact Preview**) before building the full monorepo.

## Requirements

- Node.js 24 LTS (uses only `node:crypto`, `node:fs/promises`, `node:http`, `node:perf_hooks`, and built-in `fetch`).

## Run

```bash
node poc/src/run-preview.js
node poc/src/baseline-harness.js
```

## Scenarios Tested

1. `candidate-auth-regression.json`: `GET /orders/:id` switched from `required` (`admin`, `support`) to `public`.
2. `candidate-route-regression.json`: high-priority `/orders/*` wildcard shadows `/orders/admin/audit` and routes to `public-catalog-pool`.
3. `candidate-quota-regression.json`: `orders-standard` burst raised `5 -> 500`, refill raised `2/s -> 100/s`, and `outagePolicy` weakened `fail_closed -> fail_open`.
4. `candidate-safe.json`: adds a non-overlapping public `GET /catalog/featured` route; all mandatory invariants pass.

## Static Type Checking

`poc/jsconfig.json` enforces `allowJs`, `checkJs`, `strict`, `noEmit`, `noImplicitReturns`, and `noFallthroughCasesInSwitch`. Run `tsc -p poc/jsconfig.json` once TypeScript is installed as a dev dependency in Phase 1.
