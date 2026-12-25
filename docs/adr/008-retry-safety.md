# ADR 008: Strict Safe Retry Eligibility & Single Request Deadline

- **Status**: Accepted
- **Date**: 2026-12-25

## Decision

1. Enforce a single `RequestDeadline` across the initial attempt and all retries so timeout budgets never compound.
2. Retry only safe methods (`GET`, `HEAD`, `OPTIONS`) with replayable bodies before the downstream response has started. Non-idempotent `POST` requests are never retried by default.
3. Select an alternative eligible instance on retry whenever possible.
4. Never re-run authentication or consume additional rate-limit quota for internal retries.
5. Flag unsafe retry configuration changes (`RETRY_ATTEMPTS_INCREASED`, `UNSAFE_NON_IDEMPOTENT_RETRY_ENABLED`) inside Policy Impact Preview.

## Consequences

- Prevents duplicate side effects on non-idempotent APIs and limits retry amplification during upstream outages.
- Operators must explicitly verify downstream idempotency before enabling `allowNonIdempotent`.
