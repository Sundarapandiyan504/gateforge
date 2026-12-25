/**
 * Minimal OpenAPI 3.1.0 specification for GateForge Control Plane API (Phase 6).
 * Served behind administrative authentication (`OPENAPI_READ`).
 */
export function buildOpenApiSpec() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'GateForge Control Plane API',
      version: '0.6.0',
      description:
        'Administrative API for tenants, configuration drafts, immutable version publication, API keys, and audit history. Raw API key secrets are returned ONLY once on creation or rotation.',
    },
    servers: [{ url: 'http://127.0.0.1:8090' }],
    paths: {
      '/health/live': { get: { summary: 'Liveness probe' } },
      '/health/ready': { get: { summary: 'Readiness probe (PostgreSQL + Redis)' } },
      '/v1/tenants': {
        post: { summary: 'Create tenant (SUPER_ADMIN)' },
        get: { summary: 'List tenants (paginated)' },
      },
      '/v1/tenants/{id}': {
        get: { summary: 'Get tenant by ID' },
        patch: { summary: 'Update tenant name' },
      },
      '/v1/tenants/{id}/suspend': { post: { summary: 'Suspend tenant (SUPER_ADMIN)' } },
      '/v1/tenants/{id}/reactivate': { post: { summary: 'Reactivate tenant (SUPER_ADMIN)' } },
      '/v1/config/drafts': {
        post: { summary: 'Create configuration draft' },
        get: { summary: 'List tenant configuration drafts' },
      },
      '/v1/config/drafts/{id}': {
        get: { summary: 'Get configuration draft' },
        patch: { summary: 'Update draft with optimistic concurrency (409 on revision conflict)' },
      },
      '/v1/config/drafts/{id}/validate': {
        post: { summary: 'Validate & compile draft routes/upstreams' },
      },
      '/v1/config/drafts/{id}/publish': {
        post: { summary: 'Publish immutable configuration version (does NOT auto-activate)' },
      },
      '/v1/config/drafts/{id}/routes': {
        get: { summary: 'List routes in draft' },
        post: { summary: 'Add route to draft' },
      },
      '/v1/config/drafts/{id}/routes/{routeId}': {
        patch: { summary: 'Update route in draft' },
        delete: { summary: 'Remove route from draft' },
      },
      '/v1/config/versions': { get: { summary: 'List immutable published versions' } },
      '/v1/config/versions/{id}': { get: { summary: 'Get immutable published version' } },
      '/v1/api-keys': {
        post: { summary: 'Create API key (raw secret returned ONCE)' },
        get: { summary: 'List tenant API key metadata (no secrets/hashes)' },
      },
      '/v1/api-keys/{id}': { get: { summary: 'Get API key metadata (no secret/hash)' } },
      '/v1/api-keys/{id}/revoke': { post: { summary: 'Revoke API key' } },
      '/v1/api-keys/{id}/rotate': {
        post: { summary: 'Rotate API key (raw secret returned ONCE)' },
      },
      '/v1/audit-events': { get: { summary: 'List administrative audit events (read-only)' } },
      '/v1/audit-events/{id}': { get: { summary: 'Get audit event by ID' } },
    },
  };
}
