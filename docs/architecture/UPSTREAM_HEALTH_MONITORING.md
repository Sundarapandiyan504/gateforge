# GateForge — Upstream Health Monitoring

Last updated: 2026-12-25

## 1. Instance Health States

- **`UNKNOWN`**: initial state before first probe/outcome; optimistically eligible for routing during startup.
- **`HEALTHY`**: actively passing probes or passive requests.
- **`UNHEALTHY`**: reached `failureThreshold` consecutive failures; excluded from traffic until `recoveryThreshold` consecutive successes.
- **`DRAINING`**: manually excluded from new requests while in-flight requests finish.
- **`DISABLED`**: administratively disabled.

## 2. Active vs. Passive Monitoring

- **`ActiveHealthChecker`**: periodic probes with bounded `maxConcurrency`, per-instance non-overlapping `inFlight` guard, configurable `path` (never business mutation endpoints), `timeoutMs`, `expectedStatuses`, and clean `stop()` cancelling timers and clearing removed instances.
- **`isUpstreamFailureOutcome()`** (passive): counts only genuine upstream availability failures (`ECONNREFUSED`, `ENOTFOUND`, `ECONNRESET`, `EAI_AGAIN`, Undici connect/headers/body/socket errors, and configured `502`/`503`/`504` statuses). Client `401`/`403`/`429` and client aborts **never** mark an upstream unhealthy.
