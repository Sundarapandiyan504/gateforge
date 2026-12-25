import { AuthMode } from '../schemas/auth-schemas.js';

/**
 * @typedef {object} AuthorizationResult
 * @property {'ALLOW' | 'DENY'} decision
 * @property {number} statusCode
 * @property {string} reason
 */

/**
 * Pure deterministic route authorization evaluator shared by live gateway and Policy Impact Preview.
 * Default-deny: missing or invalid auth policy always denies with 403/401.
 * @param {import('../schemas/auth-schemas.js').RouteAuthPolicy | undefined | null} policy
 * @param {Readonly<import('../schemas/auth-schemas.js').AuthContext> | null | undefined} authContext
 * @returns {AuthorizationResult}
 */
export function authorizeRequest(policy, authContext) {
  if (!policy) {
    return { decision: 'DENY', statusCode: 403, reason: 'MISSING_AUTH_POLICY' };
  }

  if (policy.mode === AuthMode.PUBLIC) {
    return { decision: 'ALLOW', statusCode: 200, reason: 'PUBLIC_ROUTE' };
  }

  if (!authContext) {
    return { decision: 'DENY', statusCode: 401, reason: 'AUTH_REQUIRED' };
  }

  if (policy.mode === AuthMode.JWT && authContext.authenticationType !== 'JWT') {
    return { decision: 'DENY', statusCode: 401, reason: 'JWT_REQUIRED' };
  }
  if (policy.mode === AuthMode.API_KEY && authContext.authenticationType !== 'API_KEY') {
    return { decision: 'DENY', statusCode: 401, reason: 'API_KEY_REQUIRED' };
  }

  if (policy.allowedTenants.length > 0 && !policy.allowedTenants.includes(authContext.tenantId)) {
    return { decision: 'DENY', statusCode: 403, reason: 'TENANT_FORBIDDEN' };
  }

  if (policy.requiredRoles.length > 0) {
    const hasRole = policy.requiredRoles.some((role) => authContext.roles.includes(role));
    if (!hasRole) {
      return { decision: 'DENY', statusCode: 403, reason: 'ROLE_FORBIDDEN' };
    }
  }

  if (policy.requiredScopes.length > 0) {
    const hasAllScopes = policy.requiredScopes.every((scope) => authContext.scopes.includes(scope));
    if (!hasAllScopes) {
      return { decision: 'DENY', statusCode: 403, reason: 'SCOPE_FORBIDDEN' };
    }
  }

  return { decision: 'ALLOW', statusCode: 200, reason: 'AUTHORIZED' };
}
