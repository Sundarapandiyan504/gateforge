# GateForge — Implementation Plan

## 1. Objective

Build **GateForge**, an open-source, self-hosted, distributed API gateway and traffic management platform using **native JavaScript (ES Modules)**, **JSDoc** annotations, and strict **`checkJs`** static checking via TypeScript (`tsc --noEmit`). Wherever `GateForge_Project_Specification.docx` refers to TypeScript, this project uses native `.js` ES Modules with JSDoc and zero runtime transpilation.

Primary differentiating feature: **Policy Impact Preview** — comparing current and candidate immutable gateway configurations against sanitized, versioned synthetic request fixtures using a shared deterministic policy evaluator before activation, blocking unsafe changes, and binding approvals to SHA-256 configuration and test-evidence digests.

## 2. Environment Assessment & Constraints

Observed during Phase 0 workspace inspection (2026-12-25):

| Tool / Runtime      | Status                       | Version / Note                                                                       |
| ------------------- | ---------------------------- | ------------------------------------------------------------------------------------ |
| Node.js             | Available                    | `v24.17.0` (Node 24 LTS)                                                             |
| npm                 | Available                    | `11.13.0`                                                                            |
| pnpm                | Available                    | `10.33.0` (warning on `~/.npmrc` read permission inside sandbox)                     |
| Python              | Available                    | `3.14.6`                                                                             |
| Homebrew            | Available                    | `/usr/local/bin/brew`                                                                |
| Docker / Compose    | **Not installed**            | Required for Phase 1 Compose, Testcontainers (Phase 11), E2E & benchmarks (Phase 12) |
| k6                  | **Not installed**            | Required for Phase 12 load benchmarks                                                |
| psql / redis-server | **Not installed**            | Local DB/Redis binaries not present                                                  |
| Git inspection      | **Skipped pending approval** | Repository state checks require explicit user approval per workspace policy          |

### Technical Risks & Mitigations

1. **Missing Docker / local PostgreSQL / Redis / k6**: Phases 1–10 code, unit tests, static `checkJs`, lint, and format checks can proceed locally using Node.js 24 + pnpm. Integration tests (Testcontainers), Docker Compose verification, multi-replica E2E tests, failure injection, and k6 comparative benchmarks require Docker and k6 to be installed (or executed in CI via GitHub Actions). Every phase will report accurately which checks executed vs. which are blocked by missing container runtime.
2. **Offline simulation vs. live behavior gap**: A pure evaluator cannot reproduce live distributed Redis token-bucket state, upstream TCP latency, DNS behavior, or partial HTTP responses. Mitigation: run targeted real-HTTP parity tests against disposable gateway instances and mock upstreams in CI/Docker in addition to offline preview.
3. **Eventual consistency of config rollout**: Redis Pub/Sub notifications are best-effort and may drop during outages. Mitigation: PostgreSQL is authoritative; replicas use atomic compare-and-set activation epochs, periodic polling fallback, digest verification, atomic in-memory snapshot swap, and explicit bounded staleness policy (fail closed for protected traffic after expiry).
4. **Native JavaScript strictness (`checkJs`)**: JSDoc types can drift from runtime validation if duplicated manually. Mitigation: derive JSDoc types from Zod schemas (`/** @typedef {import('zod').z.infer<typeof Schema>} ... */`) and enforce `tsc --noEmit` with `strict: true`, `checkJs: true`, `noImplicitReturns: true`, `noFallthroughCasesInSwitch: true` in every phase.
5. **Security boundary**: Gateway authentication and RBAC do not replace upstream business-resource authorization (IDOR/object-level checks). Mitigation: strip spoofed client identity headers, document the boundary, and restrict allowed upstream origins/DNS resolution against SSRF.
6. **Sandbox network restrictions**: Loopback port binding (`127.0.0.1`) is blocked inside the standard sandbox (`EPERM`). Commands needing loopback HTTP or external npm registry access will be requested explicitly per command.

## 3. Target Repository Layout (Created Incrementally)

No empty packages are created ahead of their implementation phase.

- **Phase 0 (current)**: `IMPLEMENTATION_PLAN.md`, `TASK_TRACKER.md`, `docs/COMPETITOR_ANALYSIS.md`, `docs/PRODUCT_DIFFERENTIATION.md`, `docs/architecture/SYSTEM_DESIGN.md`, `docs/architecture/LOW_LEVEL_DESIGN.md`, `docs/adr/001-language-and-technology-stack.md`, `docs/adr/002-control-plane-data-plane.md`, `poc/`
- **Phase 1**: Root `package.json`, `pnpm-workspace.yaml`, `jsconfig.json`, `eslint.config.js`, `.prettierrc`, `vitest.config.js`, `.env.example`, `.gitignore`, `docker-compose.yml`, `packages/contracts`, `packages/database`, `packages/redis`, `packages/observability`, `migrations/`, minimal health/readiness shells for `apps/gateway` and `apps/control-api`, `examples/` mock services.
- **Phase 2**: `packages/routing`, `apps/gateway` Undici streaming reverse proxy, canonical path validation, immutable snapshot swapper.
- **Phase 3**: `packages/authentication` (jose JWT/JWKS, hashed API keys with rotation/revocation, RBAC, tenant isolation, identity header sanitization).
- **Phase 4**: `packages/rate-limiter` (Redis Lua atomic token bucket, server-time math, TTL, outage policies, bounded timeouts).
- **Phase 5**: `packages/load-balancer`, `packages/resilience` (weighted round-robin, active/passive health checks, circuit breaker state machine, safe bounded retries, 502/503/504 handling).
- **Phase 6**: Full `apps/control-api` (REST APIs, pagination, RBAC, immutable config versions, optimistic concurrency, audit events, OpenAPI/Swagger).
- **Phase 7**: `packages/policy-core`, `packages/preview-cli` (Commander.js), `fixtures/`, shared live/preview evaluator, regression classifier, CI exit codes.
- **Phase 8**: `apps/rollout-worker` + replica sync (CAS activation, Redis Pub/Sub + polling fallback, digest verification, epoch acks, bounded staleness, rollback).
- **Phase 9**: Full Prometheus metrics, Grafana dashboards, OpenTelemetry tracing, secret-redacted Pino logs.
- **Phase 10**: Security hardening review, `docs/security/THREAT_MODEL.md`, `docs/security/SECURITY_REVIEW.md`, `SECURITY.md`, remediation of critical/high findings.
- **Phase 11**: Unit, Testcontainers integration, multi-replica E2E, and failure-injection test suites under `tests/`.
- **Phase 12**: k6 performance & comparative benchmarks (`benchmarks/`), `docs/PERFORMANCE_REPORT.md`, `docs/COMPARATIVE_BENCHMARK.md`.
- **Phase 13**: GitHub Actions CI workflows (`.github/workflows/`), `README.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `LICENSE` (pending owner confirmation), `PROJECT_COMPLETION_REPORT.md`.

## 4. Sequential Phase Gates

Every phase from Phase 1 onward must pass before being marked complete:

```bash
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
```

No phase may be marked complete with unverified or blocked mandatory acceptance criteria; blockers will be explicitly recorded in `TASK_TRACKER.md`.

## 5. Go / Pivot Decision Criteria from Phase 0

The Phase 0 PoC demonstrates a concrete workflow advantage for small SaaS teams: pure offline evaluation caught 3/3 seeded regressions (including silent quota burst/refill weakening that status-code-only HTTP assertions missed) with 0 upstream calls and sub-millisecond warm latency (`0.353–1.269 ms`). **Recommendation: GO**, positioned strictly as a policy-safety-first gateway for small Node.js SaaS teams — not as a faster Kong/APISIX/Envoy replacement. Re-evaluate after Phase 12 real-gateway benchmarks against Kong + decK + Hurl/k6.
