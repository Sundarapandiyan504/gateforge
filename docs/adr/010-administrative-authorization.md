# ADR 010: Separate Administrative RBAC From Gateway Client Identity

- **Status**: Accepted
- **Date**: 2026-12-25

## Decision

1. Separate administrative authentication and roles (`SUPER_ADMIN`, `TENANT_ADMIN`, `CONFIG_EDITOR`, `REVIEWER`, `VIEWER`) completely from data-plane client authentication.
2. Enforce deny-by-default permissions (`ROLE_PERMISSIONS`) resolved from verified administrative identity and tenant memberships — never trusting arbitrary client-supplied role/tenant headers.
3. Require separation between `CONFIG_EDITOR` (edits/validates drafts) and `TENANT_ADMIN`/`SUPER_ADMIN` (publishes versions, manages API keys).

## Consequences

- Compromising a data-plane client credential cannot grant control-plane access.
- Clear foundation for Phase 7/8 approval separation-of-duties.
