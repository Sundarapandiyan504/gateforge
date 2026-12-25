# GateForge — Retry and Timeout Policy

Last updated: 2026-12-25

Implemented in `packages/resilience` (`src/retry/retry-policy.js`, `src/timeout/deadline.js`).

## 1. Single Overall Request Deadline

`RequestDeadline` computes one immutable expiration timestamp for the full incoming request. Every retry attempt checks `remainingMs()` — retries **never** reset the timeout budget.

## 2. Retry Eligibility Rules

Retries are **strictly blocked** when any of the following holds:

- Retry policy disabled or `attempt >= maxAttempts`
- Client disconnected (`clientAborted`)
- Downstream response already started (`responseStarted`)
- Overall request deadline exhausted (`remainingDeadlineMs <= 0`)
- Request body is not replayable (`!bodyReplayable`)
- Method is not safe (`GET`, `HEAD`, `OPTIONS`) unless `allowNonIdempotent: true` is explicitly configured
- Non-retryable HTTP status (e.g., `400`, `401`, `403`, `404`, `413`, `429`)

Backoff uses bounded exponential backoff with jitter capped to `remainingDeadlineMs`. Retries do **not** re-run authentication or consume additional distributed rate-limit quota.
