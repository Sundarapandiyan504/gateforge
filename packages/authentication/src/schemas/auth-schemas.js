import { z } from 'zod';

/**
 * Supported route-level authentication modes.
 */
export const AuthMode = Object.freeze({
  PUBLIC: 'PUBLIC',
  JWT: 'JWT',
  API_KEY: 'API_KEY',
  JWT_OR_API_KEY: 'JWT_OR_API_KEY',
});

/**
 * Authentication mechanisms recorded on a verified AuthContext.
 */
export const AuthType = Object.freeze({
  JWT: 'JWT',
  API_KEY: 'API_KEY',
});

/**
 * Default allowed asymmetric JWT signing algorithms (never includes `none` or symmetric HS* confusion).
 */
export const DEFAULT_ALLOWED_JWT_ALGORITHMS = Object.freeze(['RS256', 'ES256']);

export const authModeSchema = z.enum([
  AuthMode.PUBLIC,
  AuthMode.JWT,
  AuthMode.API_KEY,
  AuthMode.JWT_OR_API_KEY,
]);

export const jwtClaimsSchema = z.object({
  sub: z.string().min(1).max(256),
  tenant_id: z.string().min(1).max(128),
  roles: z.array(z.string().min(1)).default([]),
  scopes: z.array(z.string().min(1)).optional(),
  scope: z.string().optional(),
  exp: z.number().int().positive(),
  iat: z.number().int().nonnegative().optional(),
  jti: z.string().min(1).max(256).optional(),
});

export const routeAuthPolicySchema = z
  .object({
    mode: authModeSchema,
    requiredRoles: z.array(z.string().min(1)).default([]),
    requiredScopes: z.array(z.string().min(1)).default([]),
    allowedTenants: z.array(z.string().min(1)).default([]),
    forwardedHeaders: z
      .array(
        z.enum([
          'x-gateforge-tenant-id',
          'x-gateforge-user-id',
          'x-gateforge-principal',
          'x-gateforge-roles',
          'x-gateforge-scopes',
          'x-gateforge-auth-type',
        ]),
      )
      .default(['x-gateforge-tenant-id', 'x-gateforge-principal', 'x-gateforge-auth-type']),
  })
  .strict();

export const jwtVerifierConfigSchema = z
  .object({
    issuer: z.string().min(1),
    audience: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
    jwksUrl: z.string().url().optional(),
    allowedAlgorithms: z
      .array(z.string().min(1))
      .min(1)
      .default([...DEFAULT_ALLOWED_JWT_ALGORITHMS]),
    clockToleranceSeconds: z.number().int().min(0).max(300).default(30),
    jwksCacheMaxAgeMs: z.number().int().min(1000).max(3600000).default(300000),
    jwksCooldownMs: z.number().int().min(1000).max(300000).default(30000),
    jwksTimeoutMs: z.number().int().min(100).max(15000).default(3000),
    maxUnknownKidRefreshesPerMinute: z.number().int().min(1).max(100).default(5),
  })
  .strict();

/**
 * Unified verified authentication context attached by authentication logic only.
 * NEVER construct this directly from untrusted client headers.
 * @typedef {object} AuthContext
 * @property {'JWT' | 'API_KEY'} authenticationType
 * @property {string} principalId
 * @property {string | null} userId
 * @property {string} tenantId
 * @property {string | null} credentialId
 * @property {readonly string[]} roles
 * @property {readonly string[]} scopes
 * @property {string} authenticatedAt
 * @property {string | null} expiresAt
 */

/**
 * @typedef {z.infer<typeof routeAuthPolicySchema>} RouteAuthPolicy
 * @typedef {z.infer<typeof jwtVerifierConfigSchema>} JwtVerifierConfig
 */

/**
 * Build a frozen immutable AuthContext object.
 * @param {AuthContext} ctx
 * @returns {Readonly<AuthContext>}
 */
export function createAuthContext(ctx) {
  return Object.freeze({
    ...ctx,
    roles: Object.freeze([...ctx.roles]),
    scopes: Object.freeze([...ctx.scopes]),
  });
}
