# Observability Test Matrix (Phase 9)

| Scenario                                                          | Evidence                                               | Result           |
| ----------------------------------------------------------------- | ------------------------------------------------------ | ---------------- |
| Isolated per-instance Prometheus registries (no duplicate errors) | `packages/observability/tests/metrics-tracing.test.js` | **PASS**         |
| Bounded label formatting (`status_class`)                         | `metrics-tracing.test.js`                              | **PASS**         |
| W3C `traceparent` parse/create/format & malformed rejection       | `metrics-tracing.test.js`                              | **PASS**         |
| Bounded trace queue & Jaeger failure isolation                    | `metrics-tracing.test.js`                              | **PASS**         |
| Live Prometheus scrape (`gateway-1`, `gateway-2`, `control-api`)  | `GET :9090/api/v1/targets`                             | **3/3 `up`**     |
| Live Grafana health & provisioning                                | `GET :3000/api/health`                                 | `database: "ok"` |
| Live Jaeger UI                                                    | `GET :16686/`                                          | `HTTP 200`       |
