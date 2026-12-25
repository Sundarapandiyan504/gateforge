# GateForge — Configuration Lifecycle

Last updated: 2026-12-25

```text
Editable Draft (config_drafts, optimistic revision)
      ↓  POST /v1/config/drafts/:id/validate
Validated Draft (Zod + @gateforge/routing compilation)
      ↓  POST /v1/config/drafts/:id/publish
Immutable Published Version (config_versions, SHA-256 digest)
      ↓  (Phase 7) Policy Impact Preview & Evidence
      ↓  (Phase 7/8) Approval Bound to Digests
      ↓  (Phase 8) Distributed Activation Epoch & Rollback
```

**Important:** Publishing a configuration version in Phase 6 **never** activates it on gateway replicas. Unrestricted activation endpoints are intentionally absent so no administrator can bypass the mandatory Phase 7 Policy Impact Preview gate.
