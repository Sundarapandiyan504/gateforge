# ADR-012: Evidence-Bound Configuration Approval

- **Status**: Accepted
- **Date**: 2026-12-25

## Decision

Every configuration approval in `config_approvals` binds cryptographically via SHA-256 to:

1. `tenantId`
2. `baselineVersionId` + `baselineDigest`
3. `candidateVersionId` + `candidateDigest`
4. `fixtureSuiteVersionId` + `fixtureSuiteDigest`
5. `evaluatorVersion` + `blockingPolicyVersion`
6. Canonical findings and final `verdict`

Volatile fields (`runId`, timestamps, execution duration) are excluded from the canonical digest.

## Consequences

- Approvals automatically become stale when baseline, candidate, fixture suite, evaluator version, or blocking policy changes, or when evidence expires or is revoked.
- `BLOCKED` and `INCONCLUSIVE` previews can never be approved.
- SHA-256 binding detects configuration drift; it does not defend against privileged database administrators.
