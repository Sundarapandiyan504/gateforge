# ADR-016: Observability Architecture

- **Status**: Accepted
- **Date**: 2026-12-25

## Decision

1. Use `prom-client` with isolated per-instance registries (`createMetricsRegistry`) to avoid global mutable state collisions across tests and replicas.
2. Prefix default Node.js runtime metrics with `gateforge_nodejs_` and enforce bounded labels across all custom counters, gauges, and histograms.
3. Implement W3C `traceparent` propagation natively and isolate OTLP trace export inside a bounded, timeout-capped queue so telemetry outages never fail gateway traffic.

## Consequences

- Safe parallel testing and zero duplicate-metric errors.
- Bounded memory usage even when Jaeger is unreachable.
