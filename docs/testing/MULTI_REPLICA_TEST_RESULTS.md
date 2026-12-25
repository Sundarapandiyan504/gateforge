# Multi-Replica Test Results (Phase 6.2)

Date: 2026-12-25

## 1. Containerized Gateway Replicas (`docker compose --profile multi-replica`)

| Replica     |        Host Port | Health    | Verified Route | Observed                     |
| ----------- | ---------------: | --------- | -------------- | ---------------------------- |
| `gateway-1` | `127.0.0.1:8080` | `healthy` | `GET /users`   | `200 OK` (`user-service-1`)  |
| `gateway-2` | `127.0.0.1:8081` | `healthy` | `GET /orders`  | `200 OK` (`order-service-1`) |

Both replicas loaded identical config snapshot `2.0.0-local` (digest prefix `ac152277baf472f3`, 5 routes, 3 upstreams) and shared `redis://redis:6379/0`.

## 2. Two-Replica Gateway Rate-Limiting Test (`tests/proxy/rate-limit-gateway.test.js`)

- 2 independent gateway instances sharing a quota backend, capacity `100`, `300` concurrent requests → **PASS** (`1,470ms`).

## 3. Two-Replica Control-Plane PostgreSQL Test (`tests/integration/control-plane.integration.test.js`)

- Two independent `createPostgresControlPlaneStore` instances connected to one PostgreSQL 17 instance:
  - Duplicate tenant slug rejected across replicas (`ConflictError`).
  - Simultaneous `updateDraft` at `expectedRevision = 1` → exactly `1` succeeded, `1` rejected with `ConflictError` (`409`).
  - Duplicate `publishVersion` for `'1.0.0'` rejected across replicas (`ConflictError`).
  - Audit events written by replica 1 visible from replica 2.
