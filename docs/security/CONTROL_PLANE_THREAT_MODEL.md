# GateForge — Control Plane Threat Model

Last updated: 2026-12-25

| Threat                                  | Severity | Mitigation                                                                                           | Status               |
| --------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------- | -------------------- |
| Cross-tenant config or key access       | Critical | Deny-by-default tenant-scoped `requireAdminPermission()` on every endpoint                           | Implemented & tested |
| Unauthorized tenant creation/suspension | Critical | `SUPER_ADMIN`-only `tenant:manage` permission                                                        | Implemented & tested |
| Suspended tenant retaining access       | High     | `assertActiveTenantAccess()` rejects non-`SUPER_ADMIN` access with `403`                             | Implemented & tested |
| Lost updates on concurrent draft edits  | High     | Optimistic concurrency via `expectedRevision` (`409 Conflict`)                                       | Implemented & tested |
| Raw API key leakage via list/get/audit  | Critical | HMAC-SHA256 digest only; raw key returned once on create/rotate; verified absent in list/audit tests | Implemented & tested |
| SQL injection                           | Critical | Kysely parameterized query builders + Zod schema validation                                          | Implemented          |
| Premature bypass of preview gate        | Critical | No activation endpoint exposed in Phase 6                                                            | Enforced by design   |
| Tampering with audit records            | High     | Read-only audit HTTP API (no update/delete endpoints); note: DB-level tamper-proofing is not claimed | Documented           |
