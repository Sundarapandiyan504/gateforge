import { extractBearerToken } from '@gateforge/authentication';

/**
 * Create a production administrator authenticator backed by verified JWTs and
 * authoritative PostgreSQL `administrators` + `tenant_memberships` records.
 * Role and tenant claims inside the JWT payload or request headers are NEVER trusted.
 * Fails closed (returns null) on missing, invalid, expired, or suspended identities.
 * @param {object} options
 * @param {import('@gateforge/database').GateForgeKysely} options.db
 * @param {{ verifyToken: (token: string) => Promise<Readonly<import('@gateforge/authentication').AuthContext>> }} options.jwtVerifier
 * @returns {(request: { headers: Record<string, string | string[] | undefined> }) => Promise<import('./admin-auth.js').AdminIdentity | null>}
 */
export function createDatabaseAdminAuthenticator({ db, jwtVerifier }) {
  return async function authenticateAdmin(request) {
    const token = extractBearerToken(request.headers.authorization);
    if (!token) {
      return null;
    }

    /** @type {Readonly<import('@gateforge/authentication').AuthContext>} */
    let verified;
    try {
      verified = await jwtVerifier.verifyToken(token);
    } catch {
      return null;
    }

    const admin = await db
      .selectFrom('administrators')
      .selectAll()
      .where('id', '=', verified.principalId)
      .executeTakeFirst();
    if (!admin || admin.status !== 'ACTIVE') {
      return null;
    }

    const memberships = await db
      .selectFrom('tenant_memberships')
      .selectAll()
      .where('administrator_id', '=', admin.id)
      .execute();

    /** @type {Record<string, string>} */
    const tenantRoles = {};
    for (const m of memberships) {
      tenantRoles[m.tenant_id] = m.role;
    }

    return Object.freeze({
      adminId: admin.id,
      isSuperAdmin: Boolean(admin.is_super_admin),
      tenantRoles: Object.freeze(tenantRoles),
    });
  };
}
