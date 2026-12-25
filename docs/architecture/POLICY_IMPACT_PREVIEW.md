# Policy Impact Preview Architecture

```mermaid
flowchart LR
  Draft["Config Draft"] --> Pub["Publish Immutable Config Version (SHA-256)"]
  Fix["Fixture Suite Draft"] --> FPub["Publish Immutable Fixture Version (SHA-256)"]
  Pub --> Prv["POST /v1/previews"]
  FPub --> Prv
  Prv --> Eval["Pure Offline Evaluator (Zero I/O)"]
  Eval --> Diff["Regression Detector & Blocking Policy"]
  Diff --> Pg["PostgreSQL Atomic Tx: preview_runs + preview_findings"]
  Pg --> Rev["Independent Human Reviewer (/approve or /reject)"]
  Rev --> Elig["GET /v1/config/versions/:id/eligibility"]
```

## Core Principles

1. **Zero side effects**: Offline evaluation reuses `@gateforge/routing`, `@gateforge/authentication`, `@gateforge/rate-limiter`, and `@gateforge/resilience` with synthetic identities and simulated clocks. No production upstream requests or Redis mutations occur.
2. **Evidence binding**: Every completed preview binds tenant ID, baseline/candidate/fixture digests, evaluator version, blocking policy version, canonical findings, and verdict into a deterministic SHA-256 `evidenceDigest`.
3. **Fail-closed default**: Routes without an explicit `auth` policy reference deny with `401`, blocking unsafe candidates automatically.
4. **Separation of duties**: Preview/config requesters cannot approve their own configurations (`403 Forbidden`).
