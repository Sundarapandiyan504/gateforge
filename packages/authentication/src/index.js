export {
  AuthMode,
  AuthType,
  DEFAULT_ALLOWED_JWT_ALGORITHMS,
  authModeSchema,
  createAuthContext,
  jwtClaimsSchema,
  jwtVerifierConfigSchema,
  routeAuthPolicySchema,
} from './schemas/auth-schemas.js';
export { createJwtVerifier, extractBearerToken } from './jwt/jwt-verifier.js';
export {
  importEd25519PrivateKey,
  importEd25519PublicKey,
  signInternalServiceJwt,
  signReplicaEd25519Jwt,
  verifyInternalServiceJwt,
  verifyReplicaEd25519Jwt,
} from './jwt/service-jwt.js';
export { createApiKeyService, createInMemoryApiKeyStore } from './api-key/api-key-service.js';
export { authorizeRequest } from './authorization/authorizer.js';
export {
  TRUSTED_IDENTITY_HEADERS,
  applyTrustedIdentityHeaders,
} from './identity/identity-headers.js';

/**
 * @typedef {import('./schemas/auth-schemas.js').AuthContext} AuthContext
 * @typedef {import('./schemas/auth-schemas.js').RouteAuthPolicy} RouteAuthPolicy
 * @typedef {import('./schemas/auth-schemas.js').JwtVerifierConfig} JwtVerifierConfig
 * @typedef {import('./authorization/authorizer.js').AuthorizationResult} AuthorizationResult
 * @typedef {import('./api-key/api-key-service.js').ApiKeyRecord} ApiKeyRecord
 * @typedef {import('./api-key/api-key-service.js').ApiKeyStore} ApiKeyStore
 * @typedef {import('./api-key/api-key-service.js').PublicApiKeySummary} PublicApiKeySummary
 */
