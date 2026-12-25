import { ForbiddenError, UnauthorizedError } from '@gateforge/contracts';

/**
 * Administrative roles for GateForge control plane (independent from gateway client roles).
 */
export const AdminRole = Object.freeze({
  SUPER_ADMIN: 'SUPER_ADMIN',
  TENANT_ADMIN: 'TENANT_ADMIN',
  CONFIG_EDITOR: 'CONFIG_EDITOR',
  REVIEWER: 'REVIEWER',
  VIEWER: 'VIEWER',
});

/**
 * Fine-grained control-plane permissions (deny-by-default).
 */
export const AdminPermission = Object.freeze({
  TENANT_MANAGE: 'tenant:manage',
  TENANT_READ: 'tenant:read',
  DRAFT_WRITE: 'draft:write',
  DRAFT_READ: 'draft:read',
  CONFIG_PUBLISH: 'config:publish',
  CONFIG_READ: 'config:read',
  API_KEY_MANAGE: 'api_key:manage',
  API_KEY_READ: 'api_key:read',
  AUDIT_READ: 'audit:read',
  OPENAPI_READ: 'openapi:read',
  FIXTURE_WRITE: 'fixture:write',
  FIXTURE_READ: 'fixture:read',
  PREVIEW_RUN: 'preview:run',
  PREVIEW_READ: 'preview:read',
  CONFIG_APPROVE: 'config:approve',
  ACTIVATION_MANAGE: 'activation:manage',
  ACTIVATION_READ: 'activation:read',
});

/** @type {Readonly<Record<string, ReadonlySet<string>>>} */
const ROLE_PERMISSIONS = Object.freeze({
  [AdminRole.SUPER_ADMIN]: new Set(Object.values(AdminPermission)),
  [AdminRole.TENANT_ADMIN]: new Set([
    AdminPermission.TENANT_READ,
    AdminPermission.DRAFT_WRITE,
    AdminPermission.DRAFT_READ,
    AdminPermission.CONFIG_PUBLISH,
    AdminPermission.CONFIG_READ,
    AdminPermission.API_KEY_MANAGE,
    AdminPermission.API_KEY_READ,
    AdminPermission.AUDIT_READ,
    AdminPermission.OPENAPI_READ,
    AdminPermission.FIXTURE_WRITE,
    AdminPermission.FIXTURE_READ,
    AdminPermission.PREVIEW_RUN,
    AdminPermission.PREVIEW_READ,
    AdminPermission.CONFIG_APPROVE,
    AdminPermission.ACTIVATION_MANAGE,
    AdminPermission.ACTIVATION_READ,
  ]),
  [AdminRole.CONFIG_EDITOR]: new Set([
    AdminPermission.TENANT_READ,
    AdminPermission.DRAFT_WRITE,
    AdminPermission.DRAFT_READ,
    AdminPermission.CONFIG_READ,
    AdminPermission.API_KEY_READ,
    AdminPermission.OPENAPI_READ,
    AdminPermission.FIXTURE_WRITE,
    AdminPermission.FIXTURE_READ,
    AdminPermission.PREVIEW_RUN,
    AdminPermission.PREVIEW_READ,
    AdminPermission.ACTIVATION_READ,
  ]),
  [AdminRole.REVIEWER]: new Set([
    AdminPermission.TENANT_READ,
    AdminPermission.DRAFT_READ,
    AdminPermission.CONFIG_READ,
    AdminPermission.AUDIT_READ,
    AdminPermission.OPENAPI_READ,
    AdminPermission.FIXTURE_READ,
    AdminPermission.PREVIEW_READ,
    AdminPermission.CONFIG_APPROVE,
    AdminPermission.ACTIVATION_READ,
  ]),
  [AdminRole.VIEWER]: new Set([
    AdminPermission.TENANT_READ,
    AdminPermission.DRAFT_READ,
    AdminPermission.CONFIG_READ,
    AdminPermission.OPENAPI_READ,
    AdminPermission.FIXTURE_READ,
    AdminPermission.PREVIEW_READ,
    AdminPermission.ACTIVATION_READ,
  ]),
});

/**
 * Verified administrative identity produced by control-plane authentication.
 * NEVER trust arbitrary tenant/role headers from unauthenticated clients.
 * @typedef {object} AdminIdentity
 * @property {string} adminId
 * @property {boolean} isSuperAdmin
 * @property {Readonly<Record<string, string>>} tenantRoles
 */

/**
 * Check whether an admin identity holds a permission for a target tenant.
 * Deny-by-default.
 * @param {AdminIdentity | null | undefined} identity
 * @param {string} permission
 * @param {string | null} tenantId
 * @returns {boolean}
 */
export function hasAdminPermission(identity, permission, tenantId) {
  if (!identity) {
    return false;
  }
  if (identity.isSuperAdmin) {
    return ROLE_PERMISSIONS[AdminRole.SUPER_ADMIN].has(permission);
  }
  if (!tenantId) {
    return false;
  }
  const role = identity.tenantRoles[tenantId];
  if (!role) {
    return false;
  }
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

/**
 * Assert administrative permission, throwing 401/403 on denial.
 * @param {AdminIdentity | null | undefined} identity
 * @param {string} permission
 * @param {string | null} tenantId
 * @returns {AdminIdentity}
 */
export function requireAdminPermission(identity, permission, tenantId) {
  if (!identity) {
    throw new UnauthorizedError('Administrative authentication required.');
  }
  if (!hasAdminPermission(identity, permission, tenantId)) {
    throw new ForbiddenError('Insufficient administrative permissions for this operation.');
  }
  return identity;
}
