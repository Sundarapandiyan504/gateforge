# GateForge

A distributed API gateway with integrated configuration safety verification.

GateForge compares active and proposed gateway policies, detects security and behavioral regressions before deployment, and binds configuration approval to reproducible verification evidence.

> **Status: `v0.1.0-alpha` (Experimental).** Built with **native JavaScript ES Modules**, Node.js 24, JSDoc, and strict `checkJs` (`tsc --noEmit`). Zero `.ts` application source files or runtime transpilation. Not certified for production deployment.

## Architecture

```mermaid
flowchart LR
  Client["External Client"] -->|HTTP| GW1["gateway-1 (:8080)"]
  Client -->|HTTP| GW2["gateway-2 (:8081)"]
  GW1 -->|Undici Stream| UP["Upstream Services"]
  GW2 -->|Undici Stream| UP
  GW1 -->|Lua Token Bucket / PubSub Hints| RD["Redis 7"]
  GW2 -->|Lua Token Bucket / PubSub Hints| RD
  Admin["Admin (Bearer JWT)"] -->|REST API| CA["control-api (:8090)"]
  CA -->|Authoritative TX + Outbox| PG["PostgreSQL 17"]
  CA -->|Outbox Dispatch| RD
  GW1 -. "/metrics" .-> PROM["Prometheus (:9090)"]
  GW2 -. "/metrics" .-> PROM
  CA -. "/metrics" .-> PROM
  PROM --> GRAF["Grafana (:3000)"]
```

## Key Capabilities

- **Policy Impact Preview (`@gateforge/policy-core`)** — Reuses the live gateway's routing, authz, rate-limit, and retry decision functions offline with zero upstream or Redis side effects, detects regressions (`AUTH_BYPASS`, `ROLE_REQUIREMENT_REMOVED`, `CROSS_TENANT_ACCESS_EXPANDED`, `QUOTA_WEAKENED`, `UNSAFE_RETRY_ENABLED`, `ROUTE_SHADOWED`), and binds approvals to canonical SHA-256 evidence digests with separation of duties.
- **Core Data Plane (`apps/gateway`)** — Deterministic routing precedence, canonical path validation, streaming Undici reverse proxy, SSRF + DNS rebinding protection, HTTP smuggling checks, round-robin / smooth weighted round-robin load balancing, active health checks, circuit breakers, request deadlines, and safe retries.
- **Security (`@gateforge/authentication`, `@gateforge/rate-limiter`)** — JWT (`jose`, RS256/ES256) and HMAC-SHA256 API keys, default-deny RBAC, distributed Redis Lua atomic token-bucket rate limiting, monotonic API key revocation via Redis Pub/Sub, DB-backed admin JWT verification, and HTTP security headers on `control-api`.
- **Distributed Control Plane (`apps/control-api`, `migrations/001`–`004`)** — PostgreSQL 17 source of truth, optimistic draft revisions, immutable versions, transactional outbox, monotonic activation epochs, `.forUpdate()`-serialized replica acknowledgements, and rollback as a higher-epoch activation.
- **Observability (`@gateforge/observability`)** — Pino redacted JSON logs, isolated per-instance `prom-client` registries (`GET /metrics`), native W3C `traceparent` propagation with bounded failure-isolated OTLP/HTTP export, plus Docker Compose `--profile observability` (Prometheus, Grafana, Jaeger).

## Quick Start

```bash
# Install dependencies (Node.js 24+, pnpm 10.33.0)
pnpm install --frozen-lockfile

# Run the flagship Policy Impact Preview demo (zero external dependencies required)
pnpm demo:policy-preview

# Start the full stack (2 gateway replicas + control-api + PG 17 + Redis 7 + observability)
docker compose --profile multi-replica --profile observability up -d --build

# Verify health
curl http://127.0.0.1:8090/health/ready
curl http://127.0.0.1:8080/users
curl http://127.0.0.1:8081/orders
```

Local UIs (loopback-bound):

- Control API: `http://127.0.0.1:8090`
- Gateway Replicas: `http://127.0.0.1:8080`, `http://127.0.0.1:8081`
- Prometheus: `http://127.0.0.1:9090`
- Grafana: `http://127.0.0.1:3000`
- Jaeger: `http://127.0.0.1:16686`

## Verification Commands

```bash
pnpm typecheck          # Strict checkJs (root + PoC)
pnpm lint               # ESLint flat config
pnpm format:check       # Prettier
pnpm test:coverage      # Unit + security tests (26 files, 101 tests)
pnpm test:security      # Security regression suite (8 tests)
pnpm test:proxy         # Real HTTP proxy socket tests (5 files, 15 tests)
pnpm test:integration   # Testcontainers PG 17 + Redis 7 (6 files, 9 tests)
pnpm test:e2e           # Live Compose stack + 500-req smoke load (2 tests)
pnpm test:concurrency   # PG 17 race stress (2 tests)
pnpm test:chaos         # Controlled container stop/start recovery (3 tests)
pnpm audit              # Dependency vulnerability scan
```

## Measured Results (`v0.1.0-alpha`)

- **Automated tests**: **132/132 unique tests passing** (`40` files, `0` failed, `0` skipped)
- **Dependency audit**: `0` critical, `0` high (`pnpm audit --prod --audit-level=high`: clean)
- **Container Trivy scans** (without `--ignore-unfixed`): **`0` `HIGH`/`CRITICAL`** on both `gateforge-gateway-1:latest` and `gateforge-control-api:latest` (`alpine 3.25.1`)
- **Internal scalability** (Intel Mac `x86_64`, 4-CPU / 4-GB Colima VM, 3 × 500 req, concurrency `25`, [raw artifact](benchmarks/results/raw/phase12-1798214553005.json)): single replica avg **`622 RPS`**, two replicas avg **`686 RPS`** (scaling factor **`1.10`** — client/loopback-bound on a single VM).
- **Policy Impact Preview safety dataset** (10 labeled cases: 8 regressions, 2 safe changes): `TP=8`, `FP=0`, `FN=0`, `TN=2`, **Precision `1.000`**, **Recall `1.000`**, `29.4ms`, **`0` upstream requests, `0` Redis mutations**.
- **Competitor runtime comparisons (Kong, APISIX, Envoy)**: **`NOT_EXECUTED`** — no comparative performance superiority claims are made.

## Known Limitations

See [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) and [docs/PROJECT_COMPLETION_REPORT.md](docs/PROJECT_COMPLETION_REPORT.md).

## Contributing & Security

- [CONTRIBUTING.md](CONTRIBUTING.md)
- [SECURITY.md](SECURITY.md)
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- [CHANGELOG.md](CHANGELOG.md)

## License

MIT License — see [LICENSE](LICENSE). Copyright (c) 2026 Sundara Pandiyan.
