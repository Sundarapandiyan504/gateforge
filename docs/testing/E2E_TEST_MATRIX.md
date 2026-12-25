# E2E Test Matrix (Phase 11)

| Scenario                                        | Test File                          | Expected                                            | Observed                            | Status   |
| ----------------------------------------------- | ---------------------------------- | --------------------------------------------------- | ----------------------------------- | -------- |
| Live stack readiness & headers                  | `tests/e2e/live-stack.e2e.test.js` | `200`, `nosniff`, `DENY`, `no-referrer`, `no-store` | Verified                            | **PASS** |
| Unauth + spoofed headers on `/v1/tenants`       | `live-stack.e2e.test.js`           | Fail closed (`401` or unmounted `404`)              | Verified                            | **PASS** |
| Live proxying across both replicas              | `live-stack.e2e.test.js`           | `200` on `/users`, `/orders`, `/payments/simulate`  | Verified                            | **PASS** |
| Prometheus `3/3 up`, Grafana `ok`, Jaeger `200` | `live-stack.e2e.test.js`           | All healthy                                         | Verified                            | **PASS** |
| 500-req smoke load (25 concurrent)              | `live-stack.e2e.test.js`           | `0` errors                                          | `703 RPS`, `p95 37.3ms`, `0` errors | **PASS** |
