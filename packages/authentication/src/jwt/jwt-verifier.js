import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from 'jose';
import { ConfigurationError, UnauthorizedError } from '@gateforge/contracts';
import {
  AuthType,
  createAuthContext,
  jwtClaimsSchema,
  jwtVerifierConfigSchema,
} from '../schemas/auth-schemas.js';

/**
 * Extract a Bearer token from an Authorization header value.
 * Rejects malformed or multi-value headers.
 * @param {string | string[] | undefined} headerValue
 * @returns {string | null}
 */
export function extractBearerToken(headerValue) {
  if (typeof headerValue !== 'string') {
    return null;
  }
  const match = headerValue.match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/);
  return match ? match[1] : null;
}

/**
 * Create a hardened JWT verifier backed by jose with explicit algorithm allowlisting,
 * trusted JWKS configuration (never from token headers), bounded cache/timeout, and
 * protection against excessive unknown-`kid` refresh floods.
 * @param {object} options
 * @param {Partial<import('../schemas/auth-schemas.js').JwtVerifierConfig>} options.config
 * @param {import('jose').JWTVerifyGetKey} [options.localKeySet]
 * @param {() => number} [options.nowMs]
 */
export function createJwtVerifier({ config, localKeySet, nowMs = () => Date.now() }) {
  const parsedConfig = jwtVerifierConfigSchema.safeParse(config);
  if (!parsedConfig.success) {
    throw new ConfigurationError('Invalid JWT verifier configuration.');
  }
  const cfg = parsedConfig.data;

  for (const alg of cfg.allowedAlgorithms) {
    if (alg.toLowerCase() === 'none') {
      throw new ConfigurationError('JWT algorithm "none" is forbidden.');
    }
  }

  const allowedAlgSet = new Set(cfg.allowedAlgorithms);

  /** @type {import('jose').JWTVerifyGetKey | null} */
  let keyResolver = localKeySet ?? null;
  if (!keyResolver) {
    if (!cfg.jwksUrl) {
      throw new ConfigurationError('Either jwksUrl or localKeySet must be provided.');
    }
    const jwksParsed = new URL(cfg.jwksUrl);
    if (jwksParsed.protocol !== 'https:' && jwksParsed.protocol !== 'http:') {
      throw new ConfigurationError('JWKS URL must use https: or http:.');
    }
    keyResolver = createRemoteJWKSet(jwksParsed, {
      cacheMaxAge: cfg.jwksCacheMaxAgeMs,
      cooldownDuration: cfg.jwksCooldownMs,
      timeoutDuration: cfg.jwksTimeoutMs,
    });
  }

  /** @type {number[]} */
  const unknownKidTimestamps = [];

  /**
   * Bound unknown-kid verification attempts per rolling minute to avoid JWKS refresh amplification.
   */
  function checkUnknownKidBudget() {
    const now = nowMs();
    while (unknownKidTimestamps.length > 0 && now - unknownKidTimestamps[0] > 60_000) {
      unknownKidTimestamps.shift();
    }
    if (unknownKidTimestamps.length >= cfg.maxUnknownKidRefreshesPerMinute) {
      throw new UnauthorizedError('Too many requests with unknown signing key ID.');
    }
    unknownKidTimestamps.push(now);
  }

  /**
   * Verify a raw Bearer JWT token and return a verified immutable AuthContext.
   * NEVER uses decoded header or payload claims as trusted identity prior to signature verification.
   * @param {string | null} token
   * @returns {Promise<Readonly<import('../schemas/auth-schemas.js').AuthContext>>}
   */
  async function verifyToken(token) {
    if (!token) {
      throw new UnauthorizedError('Missing or malformed Bearer token.');
    }

    let protectedHeader;
    try {
      protectedHeader = decodeProtectedHeader(token);
    } catch (err) {
      throw new UnauthorizedError('Malformed JWT header.', err);
    }

    // Refuse untrusted algorithm or any token trying to inject external JWKS/key sources.
    if (typeof protectedHeader.alg !== 'string' || !allowedAlgSet.has(protectedHeader.alg)) {
      throw new UnauthorizedError('Unsupported or disallowed JWT signing algorithm.');
    }
    if ('jku' in protectedHeader || 'x5u' in protectedHeader || 'jwk' in protectedHeader) {
      throw new UnauthorizedError('Token-supplied key URLs or embedded keys are forbidden.');
    }

    let verifiedPayload;
    try {
      const result = await jwtVerify(
        token,
        /** @type {import('jose').JWTVerifyGetKey} */ (keyResolver),
        {
          issuer: cfg.issuer,
          audience: cfg.audience,
          algorithms: [...cfg.allowedAlgorithms],
          clockTolerance: cfg.clockToleranceSeconds,
          requiredClaims: ['exp', 'sub'],
        },
      );
      verifiedPayload = result.payload;
    } catch (err) {
      const code =
        err !== null && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
          ? err.code
          : '';
      if (code === 'ERR_JWKS_NO_MATCHING_KEY') {
        checkUnknownKidBudget();
        throw new UnauthorizedError('JWT signing key not found.', err);
      }
      if (code === 'ERR_JWKS_TIMEOUT' || code === 'ERR_JWKS_INVALID') {
        throw new UnauthorizedError('Unable to verify JWT against trusted JWKS.', err);
      }
      throw new UnauthorizedError('Invalid or expired JWT.', err);
    }

    const parsedClaims = jwtClaimsSchema.safeParse(verifiedPayload);
    if (!parsedClaims.success) {
      throw new UnauthorizedError('JWT missing required or valid identity claims.');
    }

    const claims = parsedClaims.data;
    const scopeList =
      claims.scopes ??
      (typeof claims.scope === 'string'
        ? claims.scope
            .split(' ')
            .map((s) => s.trim())
            .filter(Boolean)
        : []);

    return createAuthContext({
      authenticationType: AuthType.JWT,
      principalId: claims.sub,
      userId: claims.sub,
      tenantId: claims.tenant_id,
      credentialId: claims.jti ?? null,
      roles: claims.roles,
      scopes: scopeList,
      authenticatedAt: new Date(nowMs()).toISOString(),
      expiresAt: new Date(claims.exp * 1000).toISOString(),
    });
  }

  return { verifyToken };
}
