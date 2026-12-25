# Distributed Activation Test Matrix (Phase 8)

| Scenario                                           | Test Suite                                   | Expected                                        | Status   |
| -------------------------------------------------- | -------------------------------------------- | ----------------------------------------------- | -------- |
| Epoch CAS concurrency (2 callers from epoch 0)     | `distributed-activation.integration.test.js` | 1 success (epoch 1), 1 `ConflictError`          | **PASS** |
| Idempotent replay                                  | `distributed-activation.integration.test.js` | Same activation ID returned                     | **PASS** |
| Outbox → real Redis Pub/Sub → 2 replicas converge  | `distributed-activation.integration.test.js` | Both `1.0.0`, status `CONVERGED`                | **PASS** |
| Tampered digest rejected                           | `config-synchronizer.test.js`                | `FAILED` (`DIGEST_MISMATCH`), old snapshot kept | **PASS** |
| Duplicate / stale epoch notification               | `config-synchronizer.test.js`                | No-op                                           | **PASS** |
| Monotonic API key cache invalidation               | `config-synchronizer.test.js`                | Older revision ignored                          | **PASS** |
| Real Redis credential revocation across 2 replicas | `distributed-activation.integration.test.js` | Both replicas revoke `< 2000ms`                 | **PASS** |
