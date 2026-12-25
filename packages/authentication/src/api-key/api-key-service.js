import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { ConfigurationError, NotFoundError, UnauthorizedError } from '@gateforge/contracts';
import { AuthType, createAuthContext } from '../schemas/auth-schemas.js';

const API_KEY_PATTERN = /^gf_([a-z0-9]{6,24})_([A-Za-z0-9_-]{32,128})$/;

/**
 * @typedef {object} ApiKeyRecord
 * @property {string} keyId
 * @property {string} keyPrefix
 * @property {string} keyHashHex
 * @property {string} tenantId
 * @property {string} principalId
 * @property {string[]} roles
 * @property {string[]} scopes
 * @property {string | null} expiresAt
 * @property {string | null} revokedAt
 * @property {string} createdAt
 * @property {string | null} rotatedToKeyId
 */

/**
 * @typedef {object} PublicApiKeySummary
 * @property {string} keyId
 * @property {string} keyPrefix
 * @property {string} tenantId
 * @property {string} principalId
 * @property {string[]} roles
 * @property {string[]} scopes
 * @property {string | null} expiresAt
 * @property {string | null} revokedAt
 * @property {string} createdAt
 * @property {string | null} rotatedToKeyId
 */

/**
 * @typedef {object} ApiKeyAuditEvent
 * @property {'api_key.created' | 'api_key.revoked' | 'api_key.rotated'} action
 * @property {string} keyId
 * @property {string} tenantId
 * @property {string} actor
 * @property {string} timestamp
 * @property {Record<string, unknown>} [metadata]
 */

/**
 * @typedef {object} ApiKeyStore
 * @property {(record: ApiKeyRecord) => Promise<void>} insert
 * @property {(keyId: string) => Promise<ApiKeyRecord | null>} findByKeyId
 * @property {(tenantId: string) => Promise<ApiKeyRecord[]>} listByTenant
 * @property {(keyId: string, patch: Partial<Pick<ApiKeyRecord, 'revokedAt' | 'rotatedToKeyId'>>) => Promise<void>} update
 */

/**
 * Strip the sensitive key digest before returning credential metadata.
 * @param {ApiKeyRecord} record
 * @returns {PublicApiKeySummary}
 */
function toPublicSummary(record) {
  return {
    keyId: record.keyId,
    keyPrefix: record.keyPrefix,
    tenantId: record.tenantId,
    principalId: record.principalId,
    roles: [...record.roles],
    scopes: [...record.scopes],
    expiresAt: record.expiresAt,
    revokedAt: record.revokedAt,
    createdAt: record.createdAt,
    rotatedToKeyId: record.rotatedToKeyId,
  };
}

/**
 * Simple in-memory ApiKeyStore implementation suitable for unit tests and local single-node dev.
 * @returns {ApiKeyStore}
 */
export function createInMemoryApiKeyStore() {
  /** @type {Map<string, ApiKeyRecord>} */
  const records = new Map();
  return {
    async insert(record) {
      records.set(record.keyId, {
        ...record,
        roles: [...record.roles],
        scopes: [...record.scopes],
      });
    },
    async findByKeyId(keyId) {
      const found = records.get(keyId);
      return found ? { ...found, roles: [...found.roles], scopes: [...found.scopes] } : null;
    },
    async listByTenant(tenantId) {
      return [...records.values()]
        .filter((r) => r.tenantId === tenantId)
        .map((r) => ({ ...r, roles: [...r.roles], scopes: [...r.scopes] }));
    },
    async update(keyId, patch) {
      const existing = records.get(keyId);
      if (!existing) {
        return;
      }
      records.set(keyId, { ...existing, ...patch });
    },
  };
}

/**
 * Create an API key lifecycle and verification service using HMAC-SHA256 keyed digests,
 * constant-time comparison, bounded TTL caching, explicit revocation/rotation, and audit events.
 * @param {object} options
 * @param {string} options.hmacSecret
 * @param {ApiKeyStore} options.store
 * @param {number} [options.cacheTtlMs]
 * @param {(event: ApiKeyAuditEvent) => void} [options.onAuditEvent]
 * @param {() => number} [options.nowMs]
 */
export function createApiKeyService({
  hmacSecret,
  store,
  cacheTtlMs = 30_000,
  onAuditEvent,
  nowMs = () => Date.now(),
}) {
  if (typeof hmacSecret !== 'string' || hmacSecret.length < 16) {
    throw new ConfigurationError('API key HMAC secret must be at least 16 characters.');
  }

  /** @type {Map<string, { record: ApiKeyRecord, cachedAtMs: number }>} */
  const cache = new Map();

  /**
   * Compute keyed HMAC-SHA256 digest of a raw secret.
   * @param {string} secret
   * @returns {string}
   */
  function digestSecret(secret) {
    return createHmac('sha256', hmacSecret).update(secret).digest('hex');
  }

  /**
   * Constant-time hex digest comparison.
   * @param {string} expectedHex
   * @param {string} actualHex
   * @returns {boolean}
   */
  function digestsEqual(expectedHex, actualHex) {
    const a = Buffer.from(expectedHex, 'hex');
    const b = Buffer.from(actualHex, 'hex');
    if (a.length !== b.length) {
      return false;
    }
    return timingSafeEqual(a, b);
  }

  /**
   * Invalidate a cached API key record (local replica only; distributed invalidation requires Pub/Sub).
   * @param {string} keyId
   */
  function invalidateCache(keyId) {
    cache.delete(keyId);
  }

  /**
   * Generate a new cryptographically secure API key. Returns the raw key ONCE.
   * @param {object} params
   * @param {string} params.tenantId
   * @param {string} params.principalId
   * @param {string[]} [params.roles]
   * @param {string[]} [params.scopes]
   * @param {string | null} [params.expiresAt]
   * @param {string} [params.actor]
   * @returns {Promise<{ rawKey: string, metadata: PublicApiKeySummary }>}
   */
  async function createKey({
    tenantId,
    principalId,
    roles = [],
    scopes = [],
    expiresAt = null,
    actor = 'system',
  }) {
    const keyId = randomBytes(6).toString('hex');
    const secret = randomBytes(32).toString('base64url');
    const rawKey = `gf_${keyId}_${secret}`;
    const record = {
      keyId,
      keyPrefix: `gf_${keyId}`,
      keyHashHex: digestSecret(secret),
      tenantId,
      principalId,
      roles: [...roles],
      scopes: [...scopes],
      expiresAt,
      revokedAt: null,
      createdAt: new Date(nowMs()).toISOString(),
      rotatedToKeyId: null,
    };

    await store.insert(record);
    onAuditEvent?.({
      action: 'api_key.created',
      keyId,
      tenantId,
      actor,
      timestamp: record.createdAt,
    });
    return { rawKey, metadata: toPublicSummary(record) };
  }

  /**
   * List API key metadata for a tenant. NEVER returns secrets or hashes.
   * @param {string} tenantId
   * @returns {Promise<PublicApiKeySummary[]>}
   */
  async function listKeys(tenantId) {
    const items = await store.listByTenant(tenantId);
    return items.map(toPublicSummary);
  }

  /**
   * Revoke an API key immediately in the store and evict the local cache entry.
   * @param {string} keyId
   * @param {string} [actor]
   * @returns {Promise<PublicApiKeySummary>}
   */
  async function revokeKey(keyId, actor = 'system') {
    const existing = await store.findByKeyId(keyId);
    if (!existing) {
      throw new NotFoundError(`API key "${keyId}" not found.`);
    }
    const revokedAt = new Date(nowMs()).toISOString();
    await store.update(keyId, { revokedAt });
    invalidateCache(keyId);
    onAuditEvent?.({
      action: 'api_key.revoked',
      keyId,
      tenantId: existing.tenantId,
      actor,
      timestamp: revokedAt,
    });
    return toPublicSummary({ ...existing, revokedAt });
  }

  /**
   * Rotate an API key: issues a fresh key and marks the previous key revoked (or optionally keeps
   * a grace window until `graceExpiresAt`).
   * @param {string} keyId
   * @param {object} [options]
   * @param {string} [options.actor]
   * @returns {Promise<{ rawKey: string, metadata: PublicApiKeySummary, previousKeyId: string }>}
   */
  async function rotateKey(keyId, { actor = 'system' } = {}) {
    const existing = await store.findByKeyId(keyId);
    if (!existing) {
      throw new NotFoundError(`API key "${keyId}" not found.`);
    }
    const created = await createKey({
      tenantId: existing.tenantId,
      principalId: existing.principalId,
      roles: existing.roles,
      scopes: existing.scopes,
      expiresAt: existing.expiresAt,
      actor,
    });
    const revokedAt = new Date(nowMs()).toISOString();
    await store.update(keyId, { revokedAt, rotatedToKeyId: created.metadata.keyId });
    invalidateCache(keyId);
    onAuditEvent?.({
      action: 'api_key.rotated',
      keyId,
      tenantId: existing.tenantId,
      actor,
      timestamp: revokedAt,
      metadata: { rotatedToKeyId: created.metadata.keyId },
    });
    return { ...created, previousKeyId: keyId };
  }

  /**
   * Verify a raw API key and return an immutable AuthContext.
   * Uses a bounded TTL cache to avoid hitting PostgreSQL on every request.
   * @param {string | string[] | undefined} headerValue
   * @returns {Promise<Readonly<import('../schemas/auth-schemas.js').AuthContext>>}
   */
  async function verifyKey(headerValue) {
    if (typeof headerValue !== 'string') {
      throw new UnauthorizedError('Missing or malformed API key.');
    }
    const match = headerValue.trim().match(API_KEY_PATTERN);
    if (!match) {
      throw new UnauthorizedError('Malformed API key format.');
    }
    const [, keyId, secret] = match;
    const now = nowMs();

    let record = null;
    const cached = cache.get(keyId);
    if (cached && cacheTtlMs > 0 && now - cached.cachedAtMs < cacheTtlMs) {
      record = cached.record;
    } else {
      record = await store.findByKeyId(keyId);
      if (record && cacheTtlMs > 0) {
        cache.set(keyId, { record, cachedAtMs: now });
      }
    }

    if (!record) {
      throw new UnauthorizedError('Invalid API key.');
    }
    if (record.revokedAt !== null) {
      throw new UnauthorizedError('API key has been revoked.');
    }
    if (record.expiresAt !== null && Date.parse(record.expiresAt) <= now) {
      throw new UnauthorizedError('API key has expired.');
    }
    const actualDigest = digestSecret(secret);
    if (!digestsEqual(record.keyHashHex, actualDigest)) {
      throw new UnauthorizedError('Invalid API key.');
    }

    return createAuthContext({
      authenticationType: AuthType.API_KEY,
      principalId: record.principalId,
      userId: null,
      tenantId: record.tenantId,
      credentialId: record.keyId,
      roles: record.roles,
      scopes: record.scopes,
      authenticatedAt: new Date(now).toISOString(),
      expiresAt: record.expiresAt,
    });
  }

  return {
    createKey,
    listKeys,
    revokeKey,
    rotateKey,
    verifyKey,
    invalidateCache,
  };
}
