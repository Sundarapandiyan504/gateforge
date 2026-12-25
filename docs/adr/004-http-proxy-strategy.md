# ADR 004: Streaming HTTP/1.1 Reverse Proxy Using Undici Pools

- **Status**: Accepted
- **Date**: 2026-12-25

## Context

The data plane must forward HTTP/1.1 traffic safely with low memory overhead, connection reuse, streaming backpressure, cancellation on client disconnect, and zero custom HTTP parsing.

## Decision

1. Use **Undici `Pool`** (`packages/proxy`) managed per upstream ID with bounded `connections`, `keepAliveTimeout`, `connect.timeout`, `headersTimeout`, and `bodyTimeout`.
2. Register an encapsulated Fastify proxy scope with `addContentTypeParser('*', ...)` passing the raw Node.js `Readable` stream through directly — no JSON parsing or full-body buffering.
3. Enforce `maxBodyBytes` both via declared `Content-Length` and a streaming byte-counting `Transform` stream to protect against missing or spoofed `Content-Length` headers.
4. Propagate client disconnects using `AbortController` wired to `reply.raw.once('close', ...)`.
5. Strictly strip hop-by-hop headers, Connection-nominated headers, internal GateForge identity headers, and untrusted forwarding headers.

## Consequences

- Constant-memory streaming for large payloads (observed `7.76 MB` RSS delta during a `4 MiB` streamed response in preliminary local testing).
- Reuses TCP keep-alive connections per upstream without querying PostgreSQL or Redis on basic proxy requests.
- HTTP/2, gRPC, and WebSockets remain explicitly out of MVP scope.
