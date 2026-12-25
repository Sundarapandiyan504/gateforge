# Release Checklist (`v0.1.0-alpha`)

- [x] `GF-SEC-005` resolved with full **per-replica Ed25519 (`EdDSA`) runtime integration**: `control-api` verifies pinned public keys (`verifyReplicaEd25519Jwt`), `gateway-1` and `gateway-2` sign with separate read-only private keys (`signReplicaEd25519Jwt` via `config-synchronizer.js`), and shared `HS256` / `x-gateforge-internal-token` are disabled in `NODE_ENV=production`
- [x] Live HTTP Ed25519 replica auth verified (`validGw1=201`, `validGw2=201`, `gw1ForgingGw2Sub=401`, `gw2ClaimingGw1Body=403`, `hs256Rejected=401`)
- [x] Private keys excluded from Git (`.gitignore`) and Docker build contexts (`.dockerignore`); verified zero `.pem`/`.local` files inside either image
- [x] Multi-stage Docker runtime image hardening completed (`apps/gateway/Dockerfile`, `apps/control-api/Dockerfile`), non-root `USER node`, `apk upgrade --no-cache`, bundled `npm`/`corepack`/`pnpm` removed
- [x] Docker-based Trivy image scans clean (**`68 → 0`** `HIGH`/`CRITICAL`, verified **without `--ignore-unfixed`**) on both `gateforge-gateway-1:latest` and `gateforge-control-api:latest`
- [x] Docker-based Gitleaks secret scan clean (`no leaks found`)
- [x] CycloneDX SBOM generated at `docs/sbom/gateforge-cyclonedx.json` (`52 KB`)
- [x] `pnpm audit --prod --audit-level=high` → `No known vulnerabilities found`
- [x] Strict `checkJs` passes (`pnpm typecheck`, 0 errors, 0 `@ts-ignore`, 0 `any`)
- [x] ESLint & Prettier clean (`pnpm lint`, `pnpm format:check`)
- [x] **132/132 unique automated tests passing** across unit, security, proxy, integration, E2E, concurrency, and chaos (post-Ed25519 rebuild)
- [x] All 11 Docker Compose containers built & healthy (`multi-replica` + `observability`); migrations `001`–`004` applied
- [x] Flagship demo (`pnpm demo:policy-preview`) verified
- [x] GitHub Actions CI, security workflow, Dependabot, and PR template created & fixed
- [x] MIT `LICENSE` added (Copyright 2026 Sundara Pandiyan)
- [x] README, CONTRIBUTING, SECURITY, CODE_OF_CONDUCT, CHANGELOG updated
- [ ] **Owner approval required**: Git commit/push of security-closure & Ed25519 integration changes, tag `v0.1.0-alpha`, PR merge decisions, and public release
- [ ] **Owner approval required**: GitHub Container Registry image publishing
