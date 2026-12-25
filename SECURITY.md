# Security Policy

GateForge (`v0.1.0-alpha`) is an **experimental** distributed API gateway. Do not deploy it to production without completing your own security review, TLS termination, secret rotation, and network isolation.

## Reporting a Vulnerability

Please do **not** open a public GitHub issue for security vulnerabilities. Report suspected vulnerabilities privately to the repository maintainer with steps to reproduce and affected file paths.

## Scope & Known Limitations

- See [SECURITY_FINDINGS_REGISTER.md](docs/security/SECURITY_FINDINGS_REGISTER.md) and [KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md).
- Production startup requires `AUTH_API_KEY_HMAC_SECRET` and `INTERNAL_SERVICE_TOKEN` (`>= 16` chars).
- Never commit private signing keys, database passwords, or `.env` files.
