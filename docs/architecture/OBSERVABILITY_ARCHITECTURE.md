# Observability Architecture (Phase 9)

```mermaid
flowchart LR
  GW1["gateway-1 (/metrics)"] --> PROM["Prometheus v3.2.1 (:9090)"]
  GW2["gateway-2 (/metrics)"] --> PROM
  CA["control-api (/metrics)"] --> PROM
  PROM --> GRAF["Grafana 11.5.2 (:3000)"]
  GW1 -. "bounded OTLP/HTTP (fail-isolated)" .-> JAEG["Jaeger 1.66.0 (:16686)"]
  CA -. "bounded OTLP/HTTP (fail-isolated)" .-> JAEG
```

## Components

- **Structured Logging (`@gateforge/observability/src/logger.js`)**: Pino JSON logging with correlation ID propagation and secret redaction.
- **Prometheus Metrics (`@gateforge/observability/src/metrics/registry.js`)**: Per-instance isolated `prom-client` registries (`GET /metrics`), strictly bounded labels (zero tenant/user/request/API-key/raw-path labels), Node.js default runtime metrics prefixed with `gateforge_nodejs_`.
- **W3C Trace Propagation (`@gateforge/observability/src/tracing/propagation.js`)**: Native `traceparent` parser/generator/formatter + bounded failure-isolated OTLP/HTTP exporter queue (`maxQueueSize: 512`, `timeoutMs: 1500`).
- **Docker Compose `observability` Profile**: Optional local stack (`prometheus`, `grafana`, `jaeger`) on loopback ports only (`127.0.0.1:9090`, `127.0.0.1:3000`, `127.0.0.1:16686`).
