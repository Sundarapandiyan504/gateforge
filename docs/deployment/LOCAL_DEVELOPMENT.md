# GateForge — Local Development Guide

Last updated: 2026-12-25

## 1. Prerequisites

| Tool                       | Required Version              | Purpose                                                             |
| -------------------------- | ----------------------------- | ------------------------------------------------------------------- |
| Node.js                    | `>=24.0.0` (24 LTS)           | Native ES Module runtime (`node --watch`, zero transpilation)       |
| pnpm                       | `>=10.0.0` (`10.33.0` pinned) | Monorepo workspace package manager                                  |
| Docker Engine + Compose v2 | Recommended                   | Runs PostgreSQL 17, Redis 7, Testcontainers, and multi-replica demo |
| k6                         | Phase 12 only                 | Load and comparative benchmarking                                   |

## 2. Installing Docker (Not Currently Present on Host)

GateForge uses containerized PostgreSQL and Redis rather than requiring separate host database installations. On macOS, install **one** of the following (administrator privileges / interactive confirmation required):

- **Docker Desktop for Mac**: https://www.docker.com/products/docker-desktop/
- **Homebrew cask**: `brew install --cask docker` (then launch Docker Desktop to start the daemon)
- **Alternative (Colima + Docker CLI)**: `brew install docker docker-compose colima && colima start`

Verify after installation:

```bash
docker --version
docker compose version
```

For Phase 12 benchmarks, install k6 via `brew install k6`.

## 3. Initial Setup

```bash
cd /Users/a1989/sundar/gateforge
cp .env.example .env
pnpm install
```

Review `.env` and adjust ports/credentials for local development. Never commit `.env` or production credentials.

## 4. Running Without Docker (Checks & Unit Tests)

```bash
pnpm typecheck      # Strict checkJs via tsc --noEmit (root + poc)
pnpm lint           # ESLint flat config
pnpm format:check   # Prettier verification
pnpm test:unit      # Vitest unit tests (contracts, observability, db, redis, apps, mocks, PoC)
pnpm test:coverage  # Unit test coverage report
pnpm poc:preview    # Phase 0 offline Policy Impact Preview PoC
```

## 5. Running Full Stack With Docker Compose

Once Docker is installed and running:

```bash
docker compose config
docker compose up -d
docker compose ps
```

Check endpoints:

- Gateway liveness/readiness: `http://127.0.0.1:8080/health/live` and `/health/ready`
- Control API liveness/readiness: `http://127.0.0.1:8090/health/live` and `/health/ready`

To run with a second gateway replica:

```bash
docker compose --profile multi-replica up -d
```

PostgreSQL and Redis are bound only to the internal `gateforge_internal` Docker network and are **not** exposed on host ports by default.

## 6. Database Migrations

Against a reachable PostgreSQL instance configured via `PG*` environment variables:

```bash
pnpm db:status
pnpm db:migrate
```

Migrations are native ES Module JavaScript files under `migrations/` executed directly by Kysely Migrator without compilation.
