# Release Checklist (`v0.1.0-alpha`)

- [x] `GF-SEC-005` resolved (scoped HS256 internal service JWTs, shared token disabled in production)
- [x] Strict `checkJs` passes (`pnpm typecheck`, 0 errors, 0 `@ts-ignore`, 0 `any`)
- [x] ESLint & Prettier clean (`pnpm lint`, `pnpm format:check`)
- [x] **129/129 unique automated tests passing** across unit, security, proxy, integration, E2E, concurrency, and chaos
- [x] `pnpm audit --prod --audit-level=high` → `No known vulnerabilities found`
- [x] All 11 Docker Compose containers built & healthy (`multi-replica` + `observability`)
- [x] Flagship demo (`pnpm demo:policy-preview`) verified
- [x] GitHub Actions CI, security workflow, Dependabot, and PR template created
- [x] README, CONTRIBUTING, SECURITY, CODE_OF_CONDUCT, CHANGELOG updated
- [ ] Gitleaks, Trivy, CycloneDX SBOM (`NOT EXECUTED` locally — tools not installed)
- [ ] **Owner approval required**: choose `LICENSE` (e.g., MIT)
- [ ] **Owner approval required**: Git commit/push, tag `v0.1.0-alpha`, and public repository creation
- [ ] **Owner approval required**: GitHub Container Registry image publishing
