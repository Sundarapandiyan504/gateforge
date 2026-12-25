# GateForge — Circuit Breaker Architecture

Last updated: 2026-12-25

Implemented in `packages/resilience` (`src/circuit-breaker/circuit-breaker.js`).

## 1. State Transitions

- **`CLOSED`**: forwards requests; records failure timestamps in a bounded rolling `observationWindowMs`; opens when `failureThreshold` is reached.
- **`OPEN`**: rejects calls (`acquire()` returns `null`) until `openDurationMs` elapses.
- **`HALF_OPEN`**: allows at most `halfOpenMaxProbes` concurrent recovery probes; closes after `recoverySuccessThreshold` consecutive successes, or immediately reopens on any failure.

## 2. Memory & Clock Guarantees

- Uses an injectable monotonic clock (`nowMs`) for deterministic testing.
- Failure history array is pruned to `observationWindowMs` and bounded to `failureThreshold * 2`.
- State is replica-local in the MVP (documented limitation).
