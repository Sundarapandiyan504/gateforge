/**
 * All internal GateForge identity headers that must NEVER be accepted from clients.
 */
export const TRUSTED_IDENTITY_HEADERS = Object.freeze([
  'x-gateforge-tenant-id',
  'x-gateforge-user-id',
  'x-gateforge-principal',
  'x-gateforge-roles',
  'x-gateforge-scopes',
  'x-gateforge-auth-type',
]);

/**
 * Strip all client-supplied internal identity headers and inject ONLY allowlisted
 * claims from a verified AuthContext.
 * @param {Record<string, string | string[]>} headers
 * @param {Readonly<import('../schemas/auth-schemas.js').AuthContext> | null} authContext
 * @param {readonly string[]} allowlistedHeaders
 * @returns {Record<string, string | string[]>}
 */
export function applyTrustedIdentityHeaders(headers, authContext, allowlistedHeaders) {
  /** @type {Record<string, string | string[]>} */
  const out = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (TRUSTED_IDENTITY_HEADERS.includes(lower) || lower.startsWith('x-gateforge-internal-')) {
      continue;
    }
    out[lower] = value;
  }

  if (!authContext) {
    return out;
  }

  /** @type {Record<string, string | null>} */
  const values = {
    'x-gateforge-tenant-id': authContext.tenantId,
    'x-gateforge-user-id': authContext.userId,
    'x-gateforge-principal': authContext.principalId,
    'x-gateforge-roles': authContext.roles.join(','),
    'x-gateforge-scopes': authContext.scopes.join(','),
    'x-gateforge-auth-type': authContext.authenticationType,
  };

  for (const headerName of allowlistedHeaders) {
    const lower = headerName.toLowerCase();
    const val = values[lower];
    if (typeof val === 'string' && val.length > 0) {
      out[lower] = val;
    }
  }

  return out;
}
