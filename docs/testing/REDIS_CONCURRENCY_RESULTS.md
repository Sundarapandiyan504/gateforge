# Redis Concurrency Results (Phase 6.2)

Date: 2026-12-25  
Runtime: Testcontainers `redis:7-alpine` on Colima (`Docker Engine 29.5.2`)

## Results

| Suite                                                | Tests |  Duration | Status   |
| ---------------------------------------------------- | ----: | --------: | -------- |
| `tests/integration/redis.integration.test.js`        |   3/3 | `1,768ms` | **PASS** |
| `tests/integration/rate-limiter.integration.test.js` |   1/1 | `3,375ms` | **PASS** |

## 1,000-Request Atomic Lua Test

- Policy: `TENANT` scope, `capacity = 100`, `refillRate = 1` per `60,000ms` (no refill during test), `requestCost = 1`, `FAIL_CLOSED`.
- Clients: two independent `TokenBucketScriptExecutor` instances sharing the same Redis server (`i % 2 === 0 ? exec1 : exec2`).
- Total concurrent requests: `1,000`
- **Observed allowed**: `100`
- **Observed rejected**: `900`
- **Quota over-allocation**: `0`

## `SCRIPT FLUSH` (`NOSCRIPT`) Recovery

- Immediately after the 1,000-request burst, `SCRIPT FLUSH` was executed against Redis.
- Subsequent `exec1.consume()` automatically reloaded the Lua script via single-flight `SCRIPT LOAD` / `EVALSHA` recovery and returned `allowed: false` (bucket remained exhausted).

## Additional Redis Checks

- `checkHealth(3000)` returns `{ status: 'ok' }`.
- Dedicated Pub/Sub connections deliver messages over `gateforge:test`.
- Unreachable Redis (`127.0.0.1:6399`) reports `{ status: 'unavailable' }` without throwing.
