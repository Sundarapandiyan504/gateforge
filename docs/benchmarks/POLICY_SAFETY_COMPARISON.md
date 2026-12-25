# Policy Safety Comparison (Phase 12)

Evaluated against GateForge's 10-case labeled configuration safety dataset (`benchmarks/scripts/phase12-bench.js`):

| Workflow                                 | Detected (TP) | Missed (FN) | False Positives (FP) | Precision |  Recall | Upstream Calls |      Redis Mutations |
| ---------------------------------------- | ------------: | ----------: | -------------------: | --------: | ------: | -------------: | -------------------: |
| GateForge Policy Impact Preview          |           `8` |         `0` |                  `0` |   `1.000` | `1.000` |            `0` |                  `0` |
| Kong / APISIX / Envoy external workflows |           N/A |         N/A |                  N/A |       N/A |     N/A |            N/A | N/A (`NOT_EXECUTED`) |

Note: Competitors do have schema validation, diffing (`decK diff`), and external policy tooling (e.g., OPA/Conftest). GateForge's differentiation is integrating deterministic behavioral simulation, regression blocking, evidence digests, and separation-of-duties approval directly into the gateway control plane with zero custom glue scripts.
