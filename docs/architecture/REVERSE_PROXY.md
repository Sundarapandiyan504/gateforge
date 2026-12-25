# GateForge — Reverse Proxy Architecture

Last updated: 2026-12-25

Implemented in `packages/proxy` (`@gateforge/proxy`) using **Undici** `Pool` instances and integrated into `apps/gateway` inside an encapsulated Fastify plugin.

## 1. Request Lifecycle

1. Incoming request enters Fastify's encapsulated proxy scope with `addContentTypeParser('*', ...)` passing the raw `Readable` stream straight through (zero JSON parsing or full-body buffering).
2. Pin active immutable `CompiledGatewaySnapshot`.
3. Validate incoming headers (`validateIncomingHeaders`) — reject conflicting `Content-Length` arrays, malformed `Content-Length`, duplicate `Host`, or mixed `Transfer-Encoding` + `Content-Length` (`400`).
4. Normalize `Host` header (`400` if invalid/missing).
5. Canonicalize request target (`400` if ambiguous/unsafe).
6. Match route (`404` not found, `405` + `Allow` header if path matches another method).
7. Enforce `Content-Length` against route/default `maxBodyBytes` (`413`) **and** pipe request body through a streaming byte-counting `Transform` (`413` if chunked body exceeds limit).
8. Sanitize request headers (remove hop-by-hop, Connection-nominated tokens, spoofed internal identity headers, and untrusted forwarding headers; set controlled `host`, `x-correlation-id`, `x-forwarded-for`, `x-forwarded-proto`, `x-forwarded-host`).
9. Forward via reusable Undici `Pool` with bounded connect/headers/body timeouts and an `AbortController` linked to client disconnect.
10. Sanitize upstream response headers and stream `response.body` directly to client with native Node.js backpressure.

## 2. Error Code Mapping

| HTTP Status | Trigger                                                                                                              |
| ----------- | -------------------------------------------------------------------------------------------------------------------- |
| `400`       | Malformed/ambiguous path, invalid `Host`, conflicting `Content-Length`, mixed `Transfer-Encoding` + `Content-Length` |
| `404`       | No enabled route matches host + path                                                                                 |
| `405`       | Path matches enabled route(s), method not permitted (`Allow` header returned)                                        |
| `413`       | Request body exceeds route or default `maxBodyBytes` (header or streaming limit)                                     |
| `502`       | Upstream connection refused/reset/DNS failure/invalid HTTP response/bad rewrite                                      |
| `503`       | Snapshot not loaded, upstream disabled/missing, or gateway shutting down                                             |
| `504`       | Connect, headers, body, or overall request deadline exceeded                                                         |

## 3. SSRF & Destination Controls (`src/ssrf.js`)

- Only `http:` and `https:` upstream URLs permitted; embedded credentials and URL fragments are rejected.
- Cloud metadata endpoints (`169.254.169.254`, `169.254.*`, `metadata.google.internal`) are **always** rejected even if explicitly allowlisted (including IPv4-mapped IPv6 forms like `::ffff:169.254.169.254` and `::ffff:a9fe:a9fe`).
- Private/loopback IPv4 & IPv6 hosts (`localhost`, `127.*`, `10.*`, `100.64–127.*`, `172.16–31.*`, `192.168.*`, `::`, `::1`, `fc00::/7`, `fe80::/10`, and IPv4-mapped IPv6 forms) are rejected unless explicitly listed in `allowedUpstreamOrigins`.
- **DNS rebinding mitigation**: `createSafeDnsLookup()` validates resolved IP addresses at TCP socket connect time inside Undici `Pool` `connect.lookup`.
- **Redirects**: Undici `Pool.request()` does **not** auto-follow `3xx` redirects; redirect responses are returned verbatim to clients.
- Client requests never supply arbitrary upstream URLs.

### Streaming Body Limit Limitation

When a request declares an honest `Content-Length` exceeding `maxBodyBytes`, GateForge rejects it with HTTP `413` **before** opening an upstream request. When a client sends a chunked/streaming body without `Content-Length`, the byte-counting `Transform` stream aborts with HTTP `413` as soon as the limit is exceeded — however, **earlier bytes streamed before the threshold may already have reached the upstream**. GateForge therefore does **not** guarantee zero upstream bytes on unbounded chunked uploads.

### Connection Pool Draining

Replaced pools (updated upstream config) and pruned pools (removed upstream IDs via `UpstreamPoolRegistry.prune()`) are closed via `pool.close()`, allowing in-flight requests pinned to the prior snapshot to finish cleanly without leaks.

## 4. Known Limitations (Phase 2)

- One target URL per upstream ID (weighted load balancing, active/passive health checks, circuit breakers, and safe retries arrive in Phase 5).
- Authentication & RBAC enforcement arrive in Phase 3 (internal identity headers are already stripped).
- Distributed Redis rate limiting arrives in Phase 4.
- Dynamic PostgreSQL control-plane snapshots & replica sync arrive in Phases 6 & 8.
- Multi-replica Docker Compose runtime verification is blocked until Docker is installed on the host.
