# GateForge — Gateway Request Lifecycle (Phase 6.1)

Last updated: 2026-12-25

Implemented in [apps/gateway/src/app.js](file:///Users/a1989/sundar/gateforge/apps/gateway/src/app.js).

```mermaid
sequenceDiagram
    participant C as Client
    participant GW as Gateway Replica
    participant RL as Redis Lua Rate Limiter
    participant UP as Upstream Pool (LB + CB)

    C->>GW: HTTP/1.1 Request
    GW->>GW: 1. Validate headers, Host, canonical path
    GW->>GW: 2. Pin immutable snapshot
    GW->>GW: 3. Match route (404 / 405)
    GW->>GW: 4. Authenticate & Authorize (401 / 403, fail closed)
    GW->>RL: 5. Consume distributed quota ONCE (429 / 503)
    GW->>GW: 6. Create single RequestDeadline
    loop Attempt 1..maxAttempts (safe/replayable only)
        GW->>GW: 7. Select eligible instance (RR / SWRR, skip unhealthy/open CB)
        GW->>GW: 8. Acquire CircuitBreaker permit
        GW->>UP: 9. Stream via Undici Pool (remaining deadline)
        UP-->>GW: Response or network error
        GW->>GW: 10. Record passive health + CB outcome (release permit)
        GW->>GW: 11. Check isRetryEligible (never re-runs auth or quota!)
    end
    GW-->>C: Stream final response + correlation & x-ratelimit-* headers
```
