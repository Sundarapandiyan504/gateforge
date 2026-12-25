# Changelog

## [0.1.0-alpha] - 2026-12-25

Experimental initial alpha release of **GateForge** (native JavaScript ES Modules, Node.js 24, strict `checkJs`).

### Added

- Monorepo architecture with `apps/gateway`, `apps/control-api`, mock upstream services, and 10 focused workspace packages.
- Deterministic routing engine with canonical path/host validation and immutable atomic snapshots (`@gateforge/routing`).
- Streaming Undici reverse proxy with SSRF protection, DNS rebinding guards, and HTTP smuggling checks (`@gateforge/proxy`).
- JWT (`jose`, RS256/ES256) and HMAC-SHA256 API key authentication with default-deny RBAC (`@gateforge/authentication`).
- Distributed Redis Lua atomic token-bucket rate limiting with single-flight `NOSCRIPT` recovery (`@gateforge/rate-limiter`).
- Round-robin / smooth weighted round-robin load balancing, active health checks, circuit breakers, request deadlines, and safe retry policy (`@gateforge/load-balancer`, `@gateforge/resilience`).
- PostgreSQL 17 control plane (`migrations/001`–`004`), optimistic draft revisions, immutable published versions, and audit history.
- **Policy Impact Preview Engine** (`@gateforge/policy-core`) reusing exact gateway decision logic, regression detection, blocking policy, canonical SHA-256 evidence digests, and separation-of-duties human approval.
- Distributed activation with monotonic epochs, transactional outbox, Redis Pub/Sub hint notifications, replica acknowledgements (`.forUpdate()` serialized), rollback, and monotonic API key cache invalidation.
- Prometheus (`prom-client`), Grafana, Jaeger, and W3C `traceparent` observability stack (`--profile observability`).
- Security hardening: DB-backed admin JWT verifier, HTTP security headers on control API, production secret guard, and `pnpm test:security` regression suite.
- GitHub Actions CI, CodeQL/audit security workflow, Dependabot, and `pnpm demo:policy-preview`.
