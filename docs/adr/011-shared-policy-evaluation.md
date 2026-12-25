# ADR-011: Shared Policy Evaluation Engine

- **Status**: Accepted
- **Date**: 2026-12-25

## Decision

`packages/policy-core` evaluates offline Policy Impact Preview fixtures by importing the exact same runtime decision functions used by `apps/gateway`:

- `@gateforge/routing` (`evaluateRouteDecision`)
- `@gateforge/authentication` (`authorizeRequest`)
- `@gateforge/rate-limiter` (`evaluateTokenBucket`)
- `@gateforge/resilience` (`isRetryEligible`)

## Consequences

- Zero drift between offline preview semantics and live gateway policy enforcement.
- Fail-closed defaults (e.g., missing `auth` policy ref) behave identically in preview and live traffic.
- Runtime-only conditions (DNS failures, transient upstream crashes, real socket timing) remain explicitly outside offline simulation scope.
