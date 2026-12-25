# Known Limitations (`v0.1.0-alpha`)

1. **Experimental status**: GateForge `v0.1.0-alpha` is not production-certified.
2. **Competitor runtime benchmarks**: Kong Gateway, Apache APISIX, and Envoy Proxy runtime comparisons are `NOT_EXECUTED` on the 4 GB local Colima VM.
3. **Redis persistence**: Local Docker Compose runs Redis with `--appendonly no`, so volatile rate-limit buckets clear on Redis restart.
4. **Local scanner tooling**: `gitleaks`, `trivy`, `syft`, and `cyclonedx-npm` are not installed on this host (`NOT EXECUTED` locally).
5. **`k6` & `toxiproxy`**: Not installed locally; smoke load used Node.js native `fetch`, and chaos tests used `docker compose stop/start`.
6. **Combined coverage**: `pnpm test:coverage` measures the `unit` (including `security`) project; container-process coverage merge across `e2e`/`integration` is not configured.
7. **License**: Pending explicit owner selection before public release (MIT recommended).
