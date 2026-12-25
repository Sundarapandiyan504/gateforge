# GateForge — Control Plane Architecture

Last updated: 2026-12-25

Implemented in `apps/control-api` (`@gateforge/control-api`) as a Fastify application completely independent from `apps/gateway`.

## 1. Separation of Concerns

- **PostgreSQL** is the authoritative store for tenants, administrators, drafts, immutable published configuration versions, durable API key digests, and audit events.
- **Gateway data plane** never queries PostgreSQL on its hot path.
- **OpenAPI 3.1.0 specification** is served at `GET /openapi.json` behind administrative authentication (`OPENAPI_READ`).

## 2. Administrative Roles & Permissions

| Permission       | `SUPER_ADMIN` | `TENANT_ADMIN` | `CONFIG_EDITOR` | `REVIEWER` | `VIEWER` |
| ---------------- | :-----------: | :------------: | :-------------: | :--------: | :------: |
| `tenant:manage`  |      Yes      |       No       |       No        |     No     |    No    |
| `tenant:read`    |      Yes      |      Yes       |       Yes       |    Yes     |   Yes    |
| `draft:write`    |      Yes      |      Yes       |       Yes       |     No     |    No    |
| `draft:read`     |      Yes      |      Yes       |       Yes       |    Yes     |   Yes    |
| `config:publish` |      Yes      |      Yes       |       No        |     No     |    No    |
| `config:read`    |      Yes      |      Yes       |       Yes       |    Yes     |   Yes    |
| `api_key:manage` |      Yes      |      Yes       |       No        |     No     |    No    |
| `api_key:read`   |      Yes      |      Yes       |       Yes       |     No     |    No    |
| `audit:read`     |      Yes      |      Yes       |       No        |    Yes     |    No    |
| `openapi:read`   |      Yes      |      Yes       |       Yes       |    Yes     |   Yes    |

Suspended tenants block non-`SUPER_ADMIN` administrative operations with HTTP `403`.

## 3. REST API Inventory

- Tenants: `POST/GET /v1/tenants`, `GET/PATCH /v1/tenants/:id`, `POST /v1/tenants/:id/suspend`, `POST /v1/tenants/:id/reactivate`
- Drafts: `POST/GET /v1/config/drafts`, `GET/PATCH /v1/config/drafts/:id`, `POST /v1/config/drafts/:id/validate`, `POST /v1/config/drafts/:id/publish`
- Draft routes: `GET/POST /v1/config/drafts/:id/routes`, `PATCH/DELETE /v1/config/drafts/:id/routes/:routeId`
- Published versions (immutable): `GET /v1/config/versions`, `GET /v1/config/versions/:id`
- API keys: `POST/GET /v1/api-keys`, `GET /v1/api-keys/:id`, `POST /v1/api-keys/:id/revoke`, `POST /v1/api-keys/:id/rotate`
- Audit events (read-only): `GET /v1/audit-events`, `GET /v1/audit-events/:id`
- OpenAPI: `GET /openapi.json`
