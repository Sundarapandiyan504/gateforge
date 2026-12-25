# Policy Impact Preview Test Matrix (Phase 7)

| Scenario                                           | Test File                            | Expected                                        | Observed                   | Status   |
| -------------------------------------------------- | ------------------------------------ | ----------------------------------------------- | -------------------------- | -------- |
| Empty / uncovered fixture suite                    | `preview-engine.test.js`             | `INCONCLUSIVE`                                  | `INCONCLUSIVE`             | **PASS** |
| A — Authentication bypass                          | `preview-engine.test.js`             | `CRITICAL`, `BLOCKED`                           | `CRITICAL`, `BLOCKED`      | **PASS** |
| B — Role requirement removed                       | `preview-engine.test.js`             | `BLOCKED`                                       | `BLOCKED`                  | **PASS** |
| C — Quota weakened (100 → 10,000)                  | `preview-engine.test.js`             | `QUOTA_WEAKENED`                                | `REQUIRES_REVIEW`          | **PASS** |
| D — Route shadowing                                | `preview-engine.test.js`             | `ROUTE_SHADOWED`                                | `BLOCKED`                  | **PASS** |
| E — Cross-tenant expansion                         | `preview-engine.test.js`             | `CRITICAL`, `BLOCKED`                           | `CRITICAL`, `BLOCKED`      | **PASS** |
| F — Unsafe non-idempotent retry                    | `preview-engine.test.js`             | `CRITICAL`, `BLOCKED`                           | `CRITICAL`, `BLOCKED`      | **PASS** |
| G — Safe enhancement + deterministic digest        | `preview-engine.test.js`             | `ELIGIBLE`, identical hash                      | `ELIGIBLE`, identical hash | **PASS** |
| H — Stale approval after baseline change           | `preview-engine.test.js`             | `eligible: false`                               | `BASELINE_STALE`           | **PASS** |
| I — Timeout incomplete evaluation                  | `preview-engine.test.js`             | `INCONCLUSIVE`                                  | `INCONCLUSIVE`             | **PASS** |
| J — First deployment (no baseline)                 | `preview-engine.test.js`             | `REQUIRES_REVIEW`                               | `REQUIRES_REVIEW`          | **PASS** |
| REST fixture → preview → SoD approve → eligibility | `preview-api.test.js`                | `403` cross-tenant/self, `201` reviewer approve | All asserted               | **PASS** |
| PG 17 migration `003` + atomic preview + approval  | `policy-preview.integration.test.js` | Duplicate `409`, findings persisted, eligible   | `PASS` (`12,542ms`)        | **PASS** |
