# GateForge — STRIDE Threat Model (Phase 10)

```mermaid
flowchart LR
  Client["External Client (Untrusted)"] -->|HTTP| GW["Gateway Replicas (Data Plane)"]
  GW -->|Verified Upstream Traffic| UP["Mock Upstreams (Internal Network)"]
  GW -->|Redis Lua / PubSub Hints| RD["Redis 7 (Internal Only)"]
  Admin["Admin Caller (Bearer JWT)"] -->|HTTPS + JWT| CA["Control API"]
  GW -->|X-GateForge-Internal-Token| CA
  CA -->|Parameterized SQL + TX| PG["PostgreSQL 17 (Internal Only)"]
  CA -->|Outbox Dispatch| RD
```

| STRIDE                     | Component             | Threat                                                    | Mitigation                                                                                                        |
| -------------------------- | --------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Spoofing**               | Control API           | Forged admin headers or spoofed JWT roles                 | `createDatabaseAdminAuthenticator` verifies JWT (`RS256`/`ES256`) and reads roles strictly from PostgreSQL        |
| **Tampering**              | Config activation     | Altered config payload in transit / Pub/Sub               | Redis carries hint only; gateway verifies canonical SHA-256 digest before `SnapshotManager.replace()`             |
| **Repudiation**            | Admin mutations       | Unattributed config/key changes                           | Atomic PostgreSQL `audit_events` inside the mutation transaction                                                  |
| **Info Disclosure**        | Logs / Metrics / APIs | Secret leakage via logs, metrics, or raw API key reads    | Pino redaction paths, bounded Prometheus labels, HMAC-SHA256 digests only in DB                                   |
| **DoS**                    | Gateway / Preview     | Slowloris, body flooding, CPU-bound preview, Redis storms | Bounded body limits, single `RequestDeadline`, `MAX_FIXTURES_PER_SUITE = 10_000`, single-flight `NOSCRIPT` reload |
| **Elevation of Privilege** | RBAC / Multi-tenancy  | Cross-tenant IDOR, self-approval                          | Tenant-scoped queries, deny-by-default RBAC, separation-of-duties blocking self-approval                          |
