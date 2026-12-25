import { SignJWT, decodeJwt, importPKCS8, importSPKI, jwtVerify } from 'jose';
import { ForbiddenError, UnauthorizedError } from '@gateforge/contracts';

const INTERNAL_ISSUER = 'gateforge-internal';
const INTERNAL_AUDIENCE = 'gateforge-control-api';

/**
 * Import an Ed25519 PKCS#8 private key PEM for replica JWT signing.
 * @param {string} pem
 */
export async function importEd25519PrivateKey(pem) {
  return importPKCS8(pem, 'EdDSA');
}

/**
 * Import an Ed25519 SPKI public key PEM for replica JWT verification.
 * @param {string} pem
 */
export async function importEd25519PublicKey(pem) {
  return importSPKI(pem, 'EdDSA');
}

/**
 * Sign a short-lived scoped internal service JWT using per-replica Ed25519 private key (EdDSA).
 * Provides true cryptographic signing-key isolation between gateway replicas.
 * @param {object} options
 * @param {CryptoKey | import('jose').KeyObject} options.privateKey Replica-specific Ed25519 private key
 * @param {string} options.replicaId Exact replica identity (`sub`)
 * @param {string} [options.deploymentGroup]
 * @param {number} [options.ttlSeconds]
 * @returns {Promise<string>}
 */
export async function signReplicaEd25519Jwt({
  privateKey,
  replicaId,
  deploymentGroup = 'default',
  ttlSeconds = 300,
}) {
  return new SignJWT({ deploymentGroup })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuer(INTERNAL_ISSUER)
    .setAudience(INTERNAL_AUDIENCE)
    .setSubject(replicaId)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(privateKey);
}

/**
 * Verify a per-replica Ed25519 service JWT strictly against that replica's trusted public key.
 * A compromised replica cannot forge tokens for another replica even by spoofing `sub`.
 * @param {object} options
 * @param {string} options.token
 * @param {Readonly<Record<string, CryptoKey | import('jose').KeyObject>>} options.publicKeysByReplicaId
 * @param {string} [options.expectedReplicaId]
 * @returns {Promise<{ replicaId: string, deploymentGroup: string }>}
 */
export async function verifyReplicaEd25519Jwt({ token, publicKeysByReplicaId, expectedReplicaId }) {
  /** @type {import('jose').JWTPayload} */
  let unverified;
  try {
    unverified = decodeJwt(token);
  } catch {
    throw new UnauthorizedError('Malformed internal service JWT.');
  }

  const claimedReplicaId = typeof unverified.sub === 'string' ? unverified.sub : '';
  if (!claimedReplicaId) {
    throw new UnauthorizedError('Internal service JWT missing subject identity.');
  }

  const trustedPublicKey = publicKeysByReplicaId[claimedReplicaId];
  if (!trustedPublicKey) {
    throw new UnauthorizedError('Unknown internal service replica identity.');
  }

  /** @type {import('jose').JWTPayload} */
  let payload;
  try {
    const verified = await jwtVerify(token, trustedPublicKey, {
      algorithms: ['EdDSA'],
      issuer: INTERNAL_ISSUER,
      audience: INTERNAL_AUDIENCE,
      subject: claimedReplicaId,
    });
    payload = verified.payload;
  } catch {
    throw new UnauthorizedError('Invalid or expired internal service Ed25519 JWT.');
  }

  if (expectedReplicaId && claimedReplicaId !== expectedReplicaId) {
    throw new ForbiddenError(
      `Service identity "${claimedReplicaId}" cannot act on behalf of "${expectedReplicaId}".`,
    );
  }
  const deploymentGroup =
    typeof payload.deploymentGroup === 'string' ? payload.deploymentGroup : 'default';
  return { replicaId: claimedReplicaId, deploymentGroup };
}

/**
 * Legacy HS256 scoped internal service JWT signer (retained for compatibility).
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
 * Legacy HS256 scoped internal service JWT verifier (retained for compatibility).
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
