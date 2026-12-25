# GateForge — PostgreSQL Control-Plane Store

Last updated: 2026-12-25

Implemented in [apps/control-api/src/postgres-store.js](file:///Users/a1989/sundar/gateforge/apps/control-api/src/postgres-store.js) (`createPostgresControlPlaneStore(db)`) and wired in [apps/control-api/src/index.js](file:///Users/a1989/sundar/gateforge/apps/control-api/src/index.js).

## Key Guarantees

- **Production authority**: `apps/control-api/src/index.js` constructs `createPostgresControlPlaneStore(database.db)` and `createPostgresApiKeyStore(database.db)` — never silently falling back to in-memory storage.
- **Transactional writes**: `createTenant`, `updateTenant`, `createDraft`, `updateDraft`, and `publishVersion` persist both the domain mutation and its `audit_events` record inside a single PostgreSQL transaction.
- **Optimistic concurrency**: `updateDraft` uses `WHERE id = ? AND tenant_id = ? AND revision = ?`, throwing `ConflictError` (`409`) on stale revisions even across multiple independent control-api replicas.
- **Unique constraints**: PostgreSQL error `23505` maps deterministically to HTTP `409 Conflict` for duplicate tenant slugs and duplicate `(tenant_id, version)` publications.
- **No auto-activation**: `publishVersion` stores an immutable `PUBLISHED` snapshot with its SHA-256 digest and never activates it on gateway replicas.
