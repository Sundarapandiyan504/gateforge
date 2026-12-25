# Failure & Recovery Results (Phase 6.2)

Date: 2026-12-25  
Environment: Docker Compose (`--profile multi-replica`) on Colima (`x86_64`, 4 CPUs, 4 GB RAM, 20 GB disk)

|   # | Simulated Failure                                       | Expected Behavior                                                    | Observed Behavior                                                      | Recovery                            |
| --: | ------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------- |
|   1 | `docker compose stop user-service`                      | Affected route returns controlled `502`/`503`; other routes continue | `gateway-1 /users` → `502`, `gateway-1 /orders` → `200`                | `gateway-1 /users` → `200`          |
|   2 | `docker compose --profile multi-replica stop gateway-2` | `gateway-1` continues serving normally                               | `gateway-1 /orders` → `200`                                            | `gateway-2 /orders` → `200`         |
|   3 | `docker compose stop redis`                             | Readiness degrades to `503` without crashing processes               | `gateway-1 /health/ready` → `503`, `control-api /health/ready` → `503` | Both → `200`                        |
|   4 | `docker compose stop postgres`                          | `control-api` readiness degrades to `503`; `gateway` keeps serving   | `control-api /health/ready` → `503`, `gateway-1 /users` → `200`        | `control-api /health/ready` → `200` |
|   5 | `docker compose restart control-api`                    | Clean restart and readiness recovery                                 | `control-api /health/ready` → `200`                                    | All 8 containers `healthy`          |

## Limitations

- Local Docker Compose configures Redis with `--appendonly no`; volatile rate-limit buckets are cleared on Redis restart.
- Distributed API key revocation Pub/Sub propagation is scheduled for Phase 8.
