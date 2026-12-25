import { SignJWT, jwtVerify } from 'jose';
import { ForbiddenError, UnauthorizedError } from '@gateforge/contracts';

const INTERNAL_ISSUER = 'gateforge-internal';
const INTERNAL_AUDIENCE = 'gateforge-control-api';

/**
 * Sign a short-lived scoped internal service JWT for a specific gateway replica.
 * @param {object} options
 * @param {string} options.secret Shared HMAC signing key (>=16 chars)
 * @param {string} options.replicaId Exact replica identity (`sub`)
 * @param {string} [options.deploymentGroup]
 * @param {number} [options.ttlSeconds]
 * @returns {Promise<string>}
 */
export async function signInternalServiceJwt({
  secret,
  replicaId,
  deploymentGroup = 'default',
  ttlSeconds = 300,
}) {
  if (!secret || secret.length < 16) {
    throw new UnauthorizedError('Internal service signing secret is not configured.');
  }
  const key = new TextEncoder().encode(secret);
  return new SignJWT({ deploymentGroup })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(INTERNAL_ISSUER)
    .setAudience(INTERNAL_AUDIENCE)
    .setSubject(replicaId)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key);
}

/**
 * Verify a short-lived scoped internal service JWT and optionally enforce replica ownership.
 * Rejects expired tokens, wrong issuer/audience, disallowed algorithms, and cross-replica spoofing.
 * @param {object} options
 * @param {string} options.secret
 * @param {string} options.token
 * @param {string} [options.expectedReplicaId]
 * @returns {Promise<{ replicaId: string, deploymentGroup: string }>}
 */
export async function verifyInternalServiceJwt({ secret, token, expectedReplicaId }) {
  if (!secret || secret.length < 16) {
    throw new UnauthorizedError('Internal service authentication is not configured.');
  }
  const key = new TextEncoder().encode(secret);
  /** @type {import('jose').JWTPayload} */
  let payload;
  try {
    const verified = await jwtVerify(token, key, {
      algorithms: ['HS256'],
      issuer: INTERNAL_ISSUER,
      audience: INTERNAL_AUDIENCE,
    });
    payload = verified.payload;
  } catch {
    throw new UnauthorizedError('Invalid or expired internal service JWT.');
  }

  const replicaId = typeof payload.sub === 'string' ? payload.sub : '';
  if (!replicaId) {
    throw new UnauthorizedError('Internal service JWT missing subject identity.');
  }
  if (expectedReplicaId && replicaId !== expectedReplicaId) {
    throw new ForbiddenError(
      `Service identity "${replicaId}" cannot act on behalf of "${expectedReplicaId}".`,
    );
  }
  const deploymentGroup =
    typeof payload.deploymentGroup === 'string' ? payload.deploymentGroup : 'default';
  return { replicaId, deploymentGroup };
}
