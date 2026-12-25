# GateForge — Environment Configuration

Last updated: 2026-12-25

All runtime configuration is validated at startup using Zod schemas in `@gateforge/contracts`. Invalid values throw `ConfigurationError` naming only the failing variable keys — **never** echoing secret values.

See [.env.example](file:///Users/a1989/sundar/gateforge/.env.example) for safe placeholder defaults.

## Shared Runtime

| Variable                 | Type / Range                                                             | Default       | Notes                           |
| ------------------------ | ------------------------------------------------------------------------ | ------------- | ------------------------------- |
| `NODE_ENV`               | `development` \| `test` \| `production`                                  | `development` | Logged as service context       |
| `LOG_LEVEL`              | `trace` \| `debug` \| `info` \| `warn` \| `error` \| `fatal` \| `silent` | `info`        | Pino minimum log level          |
| `SHUTDOWN_TIMEOUT_MS`    | int `50–120000`                                                          | `10000`       | Graceful shutdown hard deadline |
| `HEALTHCHECK_TIMEOUT_MS` | int `50–120000`                                                          | `2000`        | Readiness dependency timeout    |

## Gateway (`apps/gateway`)

| Variable              | Type / Range                  | Default     | Notes                                 |
| --------------------- | ----------------------------- | ----------- | ------------------------------------- |
| `GATEWAY_HOST`        | non-empty string              | `0.0.0.0`   | Listen interface                      |
| `GATEWAY_PORT`        | int `1–65535`                 | `8080`      | Listen port                           |
| `GATEWAY_INSTANCE_ID` | slug (`a-zA-Z0-9._-`, max 64) | `gateway-1` | Returned in `x-gateforge-instance-id` |

## Control Plane (`apps/control-api`)

| Variable                  | Type / Range                  | Default         | Notes                                 |
| ------------------------- | ----------------------------- | --------------- | ------------------------------------- |
| `CONTROL_API_HOST`        | non-empty string              | `0.0.0.0`       | Listen interface                      |
| `CONTROL_API_PORT`        | int `1–65535`                 | `8090`          | Listen port                           |
| `CONTROL_API_INSTANCE_ID` | slug (`a-zA-Z0-9._-`, max 64) | `control-api-1` | Returned in `x-gateforge-instance-id` |

## PostgreSQL (`packages/database`, `apps/control-api`)

| Variable                  | Type / Range     | Default         | Notes                                   |
| ------------------------- | ---------------- | --------------- | --------------------------------------- |
| `PGHOST`                  | non-empty string | `127.0.0.1`     | Hostname (`postgres` in Compose)        |
| `PGPORT`                  | int `1–65535`    | `5432`          | Port                                    |
| `PGDATABASE`              | non-empty string | `gateforge`     | Database name                           |
| `PGUSER`                  | non-empty string | `gateforge_dev` | Least-privilege app user                |
| `PGPASSWORD`              | string           | `""`            | **Redacted**; never logged              |
| `PGPOOL_MAX`              | int `1–100`      | `10`            | Max pooled connections                  |
| `PG_CONNECT_TIMEOUT_MS`   | int `50–120000`  | `5000`          | Connection acquisition timeout          |
| `PG_STATEMENT_TIMEOUT_MS` | int `50–120000`  | `5000`          | Server statement + client query timeout |

## Redis (`packages/redis`, `apps/gateway`, `apps/control-api`)

| Variable                   | Type / Range     | Default     | Notes                            |
| -------------------------- | ---------------- | ----------- | -------------------------------- |
| `REDIS_HOST`               | non-empty string | `127.0.0.1` | Hostname (`redis` in Compose)    |
| `REDIS_PORT`               | int `1–65535`    | `6379`      | Port                             |
| `REDIS_PASSWORD`           | string           | `""`        | **Redacted**; omitted when empty |
| `REDIS_DB`                 | int `0–15`       | `0`         | Logical DB index                 |
| `REDIS_CONNECT_TIMEOUT_MS` | int `50–120000`  | `5000`      | Connect timeout                  |
| `REDIS_COMMAND_TIMEOUT_MS` | int `50–120000`  | `2000`      | Per-command timeout              |
| `REDIS_MAX_RETRIES`        | int `0–20`       | `5`         | Controlled reconnect cap         |

## Mock Upstream Services (`examples/*`)

| Variable                    | Default | Notes                           |
| --------------------------- | ------- | ------------------------------- |
| `USER_SERVICE_PORT`         | `4001`  | `examples/user-service`         |
| `ORDER_SERVICE_PORT`        | `4002`  | `examples/order-service`        |
| `PAYMENT_MOCK_SERVICE_PORT` | `4003`  | `examples/payment-mock-service` |
