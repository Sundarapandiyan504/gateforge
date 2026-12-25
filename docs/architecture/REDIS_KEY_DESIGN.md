# GateForge — Redis Rate-Limit Key Design

Last updated: 2026-12-25

## 1. Key Schema

```text
gateforge:rl:<tenantHash>:<policyId>:<scope>:<principalHash>
```

- `tenantHash`: first 16 hex chars of SHA-256(`tenantId`), or `anon` for unauthenticated routes.
- `policyId`: validated slug identifier from the rate-limit policy.
- `scope`: `TENANT` | `USER` | `API_KEY` | `ROUTE` | `IP_ADDRESS`.
- `principalHash`: first 16 hex chars of SHA-256(`<scopePrefix>:<verifiedValue>`).

## 2. Design Guarantees

- **Zero raw secrets**: API keys, JWTs, emails, and raw principal strings never appear in Redis keys.
- **Bounded length**: fixed-size hashes keep keys bounded under 120 bytes.
- **Replica-agnostic**: gateway replica IDs are never included, so switching replicas cannot bypass quotas.
- **Rollout-safe**: config version IDs and activation epochs are never included, so unrelated deployments do **not** reset active quotas or spawn parallel buckets.
- **Tenant-isolated**: every key scopes by `tenantHash`.

## 3. Policy Change Behavior

- When `capacity` or `refillRate` changes under the same `policyId`, existing buckets clamp defensively to the new `capacity` on the next request.
- During brief eventual-consistency rollout windows across replicas, different replicas may apply old vs. new policy parameters against the same shared bucket hash.
