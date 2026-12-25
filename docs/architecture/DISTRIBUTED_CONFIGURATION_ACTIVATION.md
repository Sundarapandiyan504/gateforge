# Distributed Configuration Activation

```mermaid
sequenceDiagram
  participant Admin
  participant ControlAPI
  participant PG as PostgreSQL 17
  participant Outbox as Outbox Dispatcher
  participant Redis as Redis Pub/Sub
  participant GW1 as Gateway Replica 1
  participant GW2 as Gateway Replica 2

  Admin->>ControlAPI: POST /v1/activations (expectedEpoch, idempotencyKey)
  ControlAPI->>PG: TX: re-verify eligibility + CAS epoch+1 + audit + outbox
  PG-->>ControlAPI: Commit
  ControlAPI-->>Admin: 202 Accepted (status: COMMITTED)
  Outbox->>PG: Claim pending outbox events
  Outbox->>Redis: PUBLISH gateforge:config:activation (hint only)
  Redis-->>GW1: Hint (epoch N)
  Redis-->>GW2: Hint (epoch N)
  GW1->>ControlAPI: GET /internal/v1/config/desired + /versions/:id
  GW2->>ControlAPI: GET /internal/v1/config/desired + /versions/:id
  GW1->>GW1: Verify SHA-256 + atomic SnapshotManager.replace()
  GW2->>GW2: Verify SHA-256 + atomic SnapshotManager.replace()
  GW1->>ControlAPI: POST /internal/v1/replicas/acknowledge (APPLIED)
  GW2->>ControlAPI: POST /internal/v1/replicas/acknowledge (APPLIED)
  ControlAPI->>PG: Mark activation CONVERGED
```

## Key Guarantees

- **PostgreSQL is authoritative**; Redis Pub/Sub carries hint-only payloads (never raw configs or API keys).
- **Monotonic epochs**: `WHERE activation_epoch = expectedEpoch` prevents concurrent split-brain activation (`409 Conflict`).
- **Transactional outbox**: publication failures never undo committed state; replicas also recover via periodic `reconcile()`.
- **Rollback is a higher-epoch activation** preserving full immutable audit history.
- **Credential revocation**: `API_KEY_REVOKED` / `API_KEY_ROTATED` events publish via `gateforge:credentials:invalidate` with monotonic revision checks so stale cache entries cannot repopulate.
