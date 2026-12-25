# Concurrency Test Results (Phase 11)

Runtime: Testcontainers `postgres:17-alpine` on Colima

| Test                           | Iterations / Contention         | Invariant                                        | Result             |
| ------------------------------ | ------------------------------- | ------------------------------------------------ | ------------------ |
| Draft optimistic revision race | 5 rounds × 4 concurrent writers | Exactly `1` fulfilled, `3` `ConflictError`       | **PASS** (`195ms`) |
| Replica acknowledgement race   | 3 simultaneous `APPLIED` acks   | `.forUpdate()` serializes cleanly to `CONVERGED` | **PASS** (`170ms`) |
