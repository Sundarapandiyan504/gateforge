# PostgreSQL Integration Results (Phase 6.2)

Date: 2026-12-25  
Runtime: Testcontainers `postgres:17-alpine` on Colima (`Docker Engine 29.5.2`)

## Command

```bash
DOCKER_HOST="unix://$HOME/.colima/default/docker.sock" \
TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock \
TESTCONTAINERS_RYUK_DISABLED=true \
pnpm test:integration
```

## Results

| Suite                                                 | Tests |   Duration | Status   |
| ----------------------------------------------------- | ----: | ---------: | -------- |
| `tests/integration/database.integration.test.js`      |   2/2 | `13,520ms` | **PASS** |
| `tests/integration/control-plane.integration.test.js` |   1/1 | `14,223ms` | **PASS** |

## Verified Capabilities

- Health check (`SELECT 1`) succeeds against PostgreSQL 17.
- Applying migrations `001_initial_foundation` and `002_control_plane_schema` from scratch succeeds.
- Repeated `migrateToLatest` execution is idempotent.
- Sequential `migrateDown` cleanly reverts `002_control_plane_schema`, then `001_initial_foundation`, and reapplies cleanly.
- Failed Kysely transactions roll back cleanly without leaving partial rows in `system_metadata`.
- Two independent `createPostgresControlPlaneStore` instances sharing one PostgreSQL database enforce:
  - Unique tenant slug (`ConflictError` / `409`).
  - Optimistic draft revision (`1` fulfilled, `1` `ConflictError`).
  - Immutable published configuration versions & duplicate version rejection (`ConflictError` / `409`).
  - Durable API key creation, HMAC-SHA256 verification, rotation, revocation (`revoked` error), and audit trail retrieval.

## Defect Found & Fixed

- **`packages/database/src/api-key-store.js`**: passing JS arrays directly to `roles_jsonb` and `scopes_jsonb` failed with PostgreSQL error `invalid input syntax for type json`. Fixed using explicit `sql\`${JSON.stringify(...)}::jsonb\``.
