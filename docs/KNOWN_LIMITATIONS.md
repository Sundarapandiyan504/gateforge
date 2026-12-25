# Known Limitations (`v0.1.0-alpha`)

1. **Experimental status**: GateForge `v0.1.0-alpha` is not production-certified.
2. **Competitor runtime benchmarks**: Kong Gateway, Apache APISIX, and Envoy Proxy runtime comparisons are `NOT_EXECUTED` on the 4 GB local Colima VM.
3. **Redis persistence**: Local Docker Compose runs Redis with `--appendonly no`, so volatile rate-limit buckets clear on Redis restart.
4. **Local key provisioning**: Local Compose mounts gitignored Ed25519 key files from `.local/keys/` read-only (`gateway-1.private.pem`, `gateway-2.private.pem`, `replica-public-keys.json`). Production deployments must inject keys via a dedicated secret manager / Vault / orchestrator secret mount and rotate them periodically.
5. **Startup migration step**: Local Docker Compose does not auto-run database migrations on `control-api` startup; run `node packages/database/src/cli.js up` before registering replicas against a fresh database volume.
6. **`k6` & `toxiproxy`**: Not installed locally; smoke load used Node.js native `fetch`, and chaos tests used `docker compose stop/start`.
7. **Combined coverage**: `pnpm test:coverage` measures the `unit` (including `security`) project; container-process coverage merge across `e2e`/`integration` is not configured.
8. **Container base image lifecycle**: Both runtime Dockerfiles run `apk upgrade --no-cache` and pass Trivy `--severity HIGH,CRITICAL` (without `--ignore-unfixed`) with `0` findings on `alpine 3.25.1`; future OS advisories require periodic image rebuilds.
