# GateForge — System Design

Last updated: 2026-12-25

## 1. High-Level Architecture

GateForge strictly separates the **Control Plane** (configuration authoring, validation, preview, approval, audit, activation coordination) from the **Data Plane** (high-throughput HTTP/1.1 streaming proxy serving immutable in-memory snapshots). PostgreSQL is the single source of truth; Redis handles distributed atomic rate limiting and best-effort rollout notifications.

```mermaid
flowchart LR
    Client["Clients"] --> GW1["Gateway Replica 1<br/>(Fastify + Undici)"]
    Client --> GW2["Gateway Replica 2<br/>(Fastify + Undici)"]

    GW1 --> UP1["Upstream Pool<br/>(orders / users / payment-mock)"]
    GW2 --> UP1

    GW1 <-->|"Lua Token Bucket"| REDIS[("Redis<br/>Rate Limits & Pub/Sub")]
    GW2 <-->|"Lua Token Bucket"| REDIS

    Admin["Admin / CI CLI<br/>(preview-cli)"] --> CTRL["Control Plane API<br/>(Fastify)"]
    CTRL <--> PG[("PostgreSQL<br/>Authoritative Store")]
    CTRL --> WORKER["Rollout Worker"]
    WORKER <--> PG
    WORKER -->|"Publish epoch event"| REDIS
    REDIS -.->|"Notify (best-effort)"| GW1
    REDIS -.->|"Notify (best-effort)"| GW2
    GW1 -.->|"Snapshot fetch & polling fallback"| CTRL
    GW2 -.->|"Snapshot fetch & polling fallback"| CTRL

    GW1 --> OBS["Prometheus / OTel / Pino"]
    GW2 --> OBS
    CTRL --> OBS
    OBS --> GRAF["Grafana"]
```

## 2. Core Design Principles

1. **No PostgreSQL on the hot path**: Proxied requests never query PostgreSQL. Each gateway replica compiles a validated configuration into an immutable snapshot and holds one snapshot reference for the full lifetime of each request.
2. **Eventual convergence, not distributed atomicity**: Replicas verify configuration SHA-256 digests, compile routes and policies, atomically swap snapshot references, and report applied epochs (`replica_acks`). Polling fallback heals missed Redis Pub/Sub messages.
3. **Bounded staleness**: If a replica cannot refresh past its configured staleness window (e.g., control-plane outage), protected routes follow the explicit fail-closed staleness policy rather than serving arbitrarily stale revocations.
4. **Shared pure policy engine**: `packages/policy-core` contains zero I/O. Both the live gateway (with real inputs) and `preview-cli` (with synthetic fixtures) call the same evaluator contracts.
5. **Fail closed on security boundaries**: Protected routes fail closed when Redis is unavailable, when JWT/JWKS verification fails, when API keys are revoked/expired, or when upstream origins violate allowlists.
6. **Native ES Module JavaScript**: All packages run directly on Node.js 24 LTS with JSDoc + strict `checkJs` (`tsc --noEmit`) and zero build/transpilation step.

## 3. Data-Plane Request Pipeline

```mermaid
sequenceDiagram
    participant C as Client
    participant GW as Gateway Replica
    participant RL as Redis (Lua)
    participant UP as Upstream Target

    C->>GW: HTTP/1.1 request
    GW->>GW: Pin current immutable snapshot ref
    GW->>GW: Validate request target, sizes & canonical path
    GW->>GW: Match host + method + route (compiled index)
    GW->>GW: Verify JWT (jose/JWKS) or API key (hashed)
    GW->>GW: Strip spoofed identity headers & enforce RBAC/tenant
    GW->>RL: Atomic EVALSHA token bucket consume (1 round trip)
    RL-->>GW: allowed / remaining / retryAfterMs
    GW->>GW: Select healthy upstream (weighted RR + circuit breaker)
    GW->>UP: Stream request via Undici pool (strip hop-by-hop headers)
    UP-->>GW: Stream response with backpressure
    GW-->>C: Stream response + correlation/trace headers
```

## 4. Control-Plane & Activation Flow

```mermaid
sequenceDiagram
    participant CI as CI / preview-cli
    participant CP as Control API
    participant PG as PostgreSQL
    participant RD as Redis Pub/Sub
    participant GW as Gateway Replicas

    CI->>CP: POST /v1/config/versions (draft)
    CP->>PG: Store immutable config + canonical SHA-256 digest
    CI->>CP: POST /v1/config/:id/preview
    CP->>CP: Evaluate fixtures (base vs candidate, 0 upstream calls)
    CP->>PG: Persist test_runs + fixture digest + regressions
    CI->>CP: POST /v1/config/:id/approve (bound to digest & test evidence)
    CP->>PG: Insert config_approvals
    CI->>CP: POST /v1/config/:id/activate (expectedEpoch)
    CP->>PG: CAS update active_configurations + insert activations
    CP->>RD: Publish { activationId, epoch, digest }
    RD-->>GW: Best-effort notification
    GW->>CP: Fetch signed/authenticated snapshot (or polling fallback)
    GW->>GW: Verify SHA-256 digest, validate, compile, atomic swap
    GW->>CP: Acknowledge applied epoch (replica_acks)
```

## 5. Planned Monorepo Modules (Added Per Phase)

| Module                    | Responsibility                                                           |  Phase |
| ------------------------- | ------------------------------------------------------------------------ | -----: |
| `packages/contracts`      | Shared Zod schemas, JSDoc types, error classes, canonical digest helpers |      1 |
| `packages/database`       | `pg` pool, Kysely instance, JSDoc DB schema types, migrations runner     |      1 |
| `packages/redis`          | `ioredis` client factory, bounded timeouts, Pub/Sub helpers, readiness   |      1 |
| `packages/observability`  | Pino logger with secret redaction, Prometheus registry, OTel hooks       |   1, 9 |
| `packages/routing`        | Canonical path validator, compiled route index, conflict detector        |      2 |
| `packages/authentication` | `jose` JWT/JWKS verifier, hashed API keys, RBAC, header sanitizer        |      3 |
| `packages/rate-limiter`   | Redis Lua atomic token bucket, server-clock refill, outage policies      |      4 |
| `packages/load-balancer`  | Weighted round-robin, upstream pools, target filtering                   |      5 |
| `packages/resilience`     | Active/passive health checks, circuit breaker, safe retry executor       |      5 |
| `packages/policy-core`    | Pure deterministic policy evaluator, diff engine, regression classifier  |      7 |
| `packages/preview-cli`    | Commander.js CLI (`validate`, `preview`, `--ci`)                         |      7 |
| `apps/gateway`            | Fastify + Undici streaming data plane + snapshot sync loop               | 1–5, 8 |
| `apps/control-api`        | Fastify control plane REST API + OpenAPI/Swagger                         |   1, 6 |
| `apps/rollout-worker`     | Rollout coordination, epoch publication, ack tracking, staleness alerts  |      8 |
| `examples/*`              | `user-service`, `order-service`, `payment-mock-service`                  |      1 |

## 6. Deferred Out-of-MVP Scope

Per specification: HTTP/2, gRPC, WebSockets, WAF, multi-region consensus, custom executable plugins, production traffic capture/replay, graphical frontend UI, MongoDB, RabbitMQ, and Kubernetes manifests are explicitly deferred.
