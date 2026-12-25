import { createHash } from 'node:crypto';
import { ConfigurationError } from '@gateforge/contracts';
import { RateLimitScope } from '../schemas/rate-limit-schema.js';

const KEY_PREFIX = 'gateforge:rl';

/**
 * Derive a fixed-length, safe digest segment so Redis keys never contain raw API keys,
 * JWT tokens, or unbounded high-cardinality user input.
 * @param {string} raw
 * @returns {string}
 */
export function hashQuotaSegment(raw) {
  return createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

/**
 * @typedef {object} QuotaIdentityInput
 * @property {import('../schemas/rate-limit-schema.js').RateLimitPolicy} policy
 * @property {string} routeId
 * @property {string | null | undefined} [tenantId]
 * @property {string | null | undefined} [userId]
 * @property {string | null | undefined} [credentialId]
 * @property {string | null | undefined} [clientIp]
 */

/**
 * Build a stable, tenant-isolated Redis key for the given policy and verified identity.
 * Explicitly excludes gateway replica ID and config version / activation epoch so quotas
 * are shared across replicas and are not reset during rollouts.
 * @param {QuotaIdentityInput} input
 * @returns {string}
 */
export function buildRateLimitKey({ policy, routeId, tenantId, userId, credentialId, clientIp }) {
  const safeTenant = tenantId ? hashQuotaSegment(tenantId) : 'anon';
  let principalRaw = '';

  switch (policy.scope) {
    case RateLimitScope.TENANT:
      if (!tenantId) {
        throw new ConfigurationError(
          `Rate-limit policy "${policy.policyId}" requires verified tenantId.`,
        );
      }
      principalRaw = `tenant:${tenantId}`;
      break;
    case RateLimitScope.USER:
      if (!userId) {
        throw new ConfigurationError(
          `Rate-limit policy "${policy.policyId}" requires verified userId.`,
        );
      }
      principalRaw = `user:${userId}`;
      break;
    case RateLimitScope.API_KEY:
      if (!credentialId) {
        throw new ConfigurationError(
          `Rate-limit policy "${policy.policyId}" requires verified credentialId.`,
        );
      }
      principalRaw = `key:${credentialId}`;
      break;
    case RateLimitScope.ROUTE:
      principalRaw = `route:${routeId}`;
      break;
    case RateLimitScope.IP_ADDRESS:
      if (!clientIp) {
        throw new ConfigurationError(
          `Rate-limit policy "${policy.policyId}" requires resolved clientIp.`,
        );
      }
      principalRaw = `ip:${clientIp}`;
      break;
    default:
      throw new ConfigurationError(`Unsupported rate-limit scope.`);
  }

  return `${KEY_PREFIX}:${safeTenant}:${policy.policyId}:${policy.scope}:${hashQuotaSegment(principalRaw)}`;
}
