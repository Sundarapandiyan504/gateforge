# GateForge — Phase 0 Verification & Phase 1 Verification Report

Date: 2026-12-25

## 1. Environment Check

| Tool                    | Observed Status                                                                |
| ----------------------- | ------------------------------------------------------------------------------ |
| Node.js                 | `v24.17.0`                                                                     |
| npm                     | `11.13.0`                                                                      |
| pnpm                    | `10.33.0`                                                                      |
| Disk available          | `288Gi` / `466Gi` (36% used) on `/Users/a1989/sundar`                          |
| Docker / Docker Compose | **Not installed** (`docker not found`)                                         |
| k6                      | **Not installed**                                                              |
| psql / redis-server     | **Not installed**                                                              |
| Git                     | **Skipped** (Git commands require explicit user approval per workspace policy) |

## 2. Installed Dependency Versions (Recorded from `pnpm-lock.yaml` / `pnpm install`)

### Root `devDependencies`

- `typescript`: `5.9.3` (dev-only static `checkJs` checker)
- `vitest`: `4.1.12`
- `@vitest/coverage-v8`: `4.1.12`
- `eslint`: `9.39.5` (note: pnpm emitted deprecation warning for ESLint 9.x)
- `@eslint/js`: `9.39.5`
- `globals`: `16.5.0`
- `prettier`: `3.10.3`
- `testcontainers`: `11.14.0`
- `@testcontainers/postgresql`: `11.14.0`
- `@testcontainers/redis`: `11.14.0`
- `@types/node`: `24.19.5`
- `@types/pg`: `8.23.1`

### Workspace Package Runtime Dependencies

- `zod`: `^4.1.12` (`packages/contracts`)
- `pino`: `^10.1.0` (`packages/observability`)
- `pg`: `^8.16.3` (`packages/database`)
- `kysely`: `^0.28.8` (`packages/database`)
- `ioredis`: `^5.8.2` (`packages/redis`)
- `fastify`: `^5.6.2` (resolved `5.12.10` in `apps/gateway`, `apps/control-api`, `examples/*`)

## 3. Command Verification Matrix

| Command                                                                              | Exit Code | Result                 | Details                                                                                                          |
| ------------------------------------------------------------------------------------ | --------: | ---------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `pnpm install`                                                                       |       `0` | **PASS**               | 11 workspace projects, 365 packages installed in `11.2s` (run outside sandbox for npm registry)                  |
| `pnpm install --offline`                                                             |       `0` | **PASS**               | Linked `@gateforge/{contracts,database,redis}` as root devDependencies for integration tests                     |
| `pnpm typecheck`                                                                     |       `0` | **PASS**               | `tsc -p jsconfig.json --noEmit && tsc -p poc/jsconfig.json --noEmit` — 0 errors, 0 `@ts-ignore`, 0 `@ts-nocheck` |
| `pnpm lint`                                                                          |       `0` | **PASS**               | ESLint flat config, 0 errors                                                                                     |
| `pnpm format:check`                                                                  |       `0` | **PASS**               | All matched files formatted with Prettier                                                                        |
| `pnpm test:coverage` (`unit`)                                                        |       `0` | **PASS**               | 10/10 test files, 32/32 tests passed in `2.58s`                                                                  |
| `node poc/src/run-preview.js`                                                        |       `0` | **PASS**               | 3/3 regressions blocked, safe candidate allowed, 0 upstream calls                                                |
| `node poc/src/run-preview.js --candidate poc/configs/candidate-auth-regression.json` |       `1` | **PASS**               | Non-zero exit code on mandatory failure                                                                          |
| `node poc/src/run-preview.js --candidate poc/configs/candidate-safe.json`            |       `0` | **PASS**               | Exit 0 on eligible safe candidate                                                                                |
| `node poc/src/baseline-harness.js`                                                   |       `0` | **PASS (preliminary)** | Local `node:http` harness (outside sandbox for loopback); not Kong/APISIX                                        |
| `pnpm test:integration`                                                              |       `1` | **BLOCKED**            | 2 suites / 5 tests skipped: `Could not find a working container runtime strategy` (Docker missing)               |
| `docker compose config`                                                              |       N/A | **NOT EXECUTED**       | Blocked — Docker not installed                                                                                   |
| `docker compose up -d`                                                               |       N/A | **NOT EXECUTED**       | Blocked — Docker not installed                                                                                   |
| `docker compose ps`                                                                  |       N/A | **NOT EXECUTED**       | Blocked — Docker not installed                                                                                   |

## 4. Unit Test Coverage Snapshot (`v8`)

Overall unit-test coverage across instrumented source files:

- **All files**: `57.6%` stmts / `60.5%` branch / `61.26%` funcs / `57.75%` lines (lowered by Docker-blocked `migrator.js` and CLI/harness scripts)
- `apps/gateway/src`: `94.87%` stmts
- `apps/control-api/src`: `71.79%` stmts
- `packages/contracts/src`: `95.38%` stmts
- `packages/observability/src`: `88.23%` stmts
- `packages/redis/src`: `58.46%` stmts (live Redis branches deferred to Testcontainers integration)
- `packages/database/src`: `24.59%` stmts (live PG pool & migrator branches deferred to Testcontainers integration)
- `poc/src/evaluator.js`: `91.52%` stmts; `poc/src/diff.js`: `92.85%` stmts

## 5. Phase 0 PoC Re-Verification Output

- Offline preview (`node poc/src/run-preview.js`):
  - `1.1.0-auth-regression`: 5/7 passed, 4 regressions, 0 upstream calls, `3.738 ms` → BLOCKED
  - `1.1.0-route-regression`: 2/7 passed, 13 regressions, 0 upstream calls, `7.760 ms` → BLOCKED
  - `1.1.0-quota-regression`: 6/7 passed, 5 regressions, 0 upstream calls, `0.604 ms` → BLOCKED
  - `1.1.0-safe`: 7/7 passed, 0 regressions, 0 upstream calls, `0.396 ms` → ELIGIBLE
- Preliminary HTTP harness (`node poc/src/baseline-harness.js`):
  - `1.1.0-auth-regression`: 2/7 failures caught, 6 upstream calls, `109.748 ms`
  - `1.1.0-route-regression`: 5/7 failures caught, 7 upstream calls, `27.570 ms`
  - `1.1.0-quota-regression`: 1/7 failures caught, 5 upstream calls, `21.334 ms` (missed `burst 5→500` and `refill 2→100`)
  - `1.1.0-safe`: 0/7 failures caught, 4 upstream calls, `18.817 ms`

> **Caveat:** The HTTP baseline above is a preliminary single-process `node:http` harness — **not** Kong + decK or Apache APISIX with Redis. Do not make competitive performance claims from these measurements.

## 6. Security Notes

- Pino redaction covers `authorization`, `x-api-key`, `cookie`, `proxy-authorization`, `password`, `token`, `jwt`, `secret`, and nested wildcard paths.
- `parseEnv()` never includes raw secret values in thrown `ConfigurationError` messages.
- `describeDatabaseTarget()` and `describeRedisTarget()` omit credentials.
- `docker-compose.yml` isolates PostgreSQL and Redis on `gateforge_internal` without publishing host ports.
- `apps/gateway` has **zero** dependency on `@gateforge/database` or PostgreSQL.
- `examples/payment-mock-service` is purely synthetic and integrates with no external payment provider.
- Redis client sets `enableOfflineQueue: false` and `maxRetriesPerRequest: 1` to avoid silent unbounded buffering or hidden fail-open behavior.
- Ignored pnpm lifecycle build scripts warning: `cpu-features@0.0.10`, `protobufjs@7.6.6`, `ssh2@1.17.0` (transitive deps of Testcontainers).

## 7. Remaining Blockers Preventing Full Runtime Sign-Off

1. **Docker & Docker Compose not installed**: Blocks live verification of `docker compose config`, `docker compose up -d`, `docker compose ps`, PostgreSQL/Redis connectivity, Kysely migrations against real PostgreSQL, and Testcontainers integration tests (`tests/integration/`).
2. **Git access pending user approval**: Repository status check and local commits have not been run.
3. **Note on ESLint version**: `eslint@9.39.5` shows a deprecation warning from pnpm; upgrading to ESLint 10 can be evaluated separately if desired.
