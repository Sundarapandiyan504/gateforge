import {
  RateLimitExceededError,
  RateLimiterUnavailableError,
  TimeoutError,
} from '@gateforge/contracts';
import { buildRateLimitKey } from '../identity/key-builder.js';
import { RateLimitFailureMode, rateLimitPolicySchema } from '../schemas/rate-limit-schema.js';

/**
 * Format standard rate-limit response headers for an evaluated decision.
 * @param {import('../schemas/rate-limit-schema.js').RateLimitDecision} decision
 * @returns {Record<string, string>}
 */
export function buildRateLimitHeaders(decision) {
  /** @type {Record<string, string>} */
  const headers = {
    'x-ratelimit-limit': String(decision.capacity),
    'x-ratelimit-remaining': String(Math.max(0, decision.remainingTokens)),
    'x-ratelimit-reset': String(Math.ceil(Math.max(0, decision.resetAfterMs) / 1000)),
  };
  if (decision.degraded) {
    headers['x-gateforge-ratelimit-status'] = 'degraded-fail-open';
  }
  if (!decision.allowed && decision.reason === 'RATE_LIMITED') {
    headers['retry-after'] = String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000)));
  }
  return headers;
}

/**
 * Create a reusable distributed rate-limit enforcer backed by Redis Lua execution.
 * Enforces explicit FAIL_CLOSED (default 503) or FAIL_OPEN (explicit opt-in + warning + metric) behavior.
 * @param {object} options
 * @param {Readonly<Record<string, unknown>>} options.policies
 * @param {{ consume: (params: { key: string, policy: import('../schemas/rate-limit-schema.js').RateLimitPolicy }) => Promise<import('../schemas/rate-limit-schema.js').RateLimitDecision> }} options.executor
 * @param {import('@gateforge/contracts').LoggerLike} [options.logger]
 * @param {import('../schemas/rate-limit-schema.js').RateLimitMetricsHooks} [options.metrics]
 */
export function createRateLimiter({ policies, executor, logger, metrics }) {
  /** @type {Map<string, import('../schemas/rate-limit-schema.js').RateLimitPolicy>} */
  const compiledPolicies = new Map();

  for (const [id, raw] of Object.entries(policies)) {
    const parsed = rateLimitPolicySchema.parse(raw);
    compiledPolicies.set(id, Object.freeze(parsed));
  }

  /**
   * Enforce a rate-limit policy for a single request.
   * Throws RateLimitExceededError (429) or RateLimiterUnavailableError (503) when denied.
   * @param {object} params
   * @param {string} params.policyId
   * @param {string} params.routeId
   * @param {string | null | undefined} [params.tenantId]
   * @param {string | null | undefined} [params.userId]
   * @param {string | null | undefined} [params.credentialId]
   * @param {string | null | undefined} [params.clientIp]
   * @returns {Promise<{ decision: import('../schemas/rate-limit-schema.js').RateLimitDecision, headers: Record<string, string> }>}
   */
  async function checkRequest({ policyId, routeId, tenantId, userId, credentialId, clientIp }) {
    const policy = compiledPolicies.get(policyId);
    if (!policy) {
      throw new RateLimiterUnavailableError(`Rate-limit policy "${policyId}" not found.`);
    }

    if (!policy.enabled) {
      /** @type {import('../schemas/rate-limit-schema.js').RateLimitDecision} */
      const disabledDecision = {
        allowed: true,
        remainingTokens: policy.capacity,
        capacity: policy.capacity,
        retryAfterMs: 0,
        resetAfterMs: 0,
        reason: 'DISABLED',
      };
      return { decision: disabledDecision, headers: {} };
    }

    const labels = { policyId: policy.policyId, scope: policy.scope };
    metrics?.onCheck?.(labels);

    const key = buildRateLimitKey({ policy, routeId, tenantId, userId, credentialId, clientIp });
    const startNs = process.hrtime.bigint();

    try {
      const decision = await executor.consume({ key, policy });
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      metrics?.onScriptDuration?.(durationMs, labels);

      const headers = buildRateLimitHeaders(decision);
      if (!decision.allowed) {
        metrics?.onRejected?.({ ...labels, reason: decision.reason });
        throw new RateLimitExceededError({
          retryAfterMs: decision.retryAfterMs,
          limit: decision.capacity,
          remaining: decision.remainingTokens,
          resetAfterMs: decision.resetAfterMs,
        });
      }

      metrics?.onAllowed?.(labels);
      return { decision, headers };
    } catch (err) {
      if (err instanceof RateLimitExceededError) {
        throw err;
      }

      const errorType = err instanceof TimeoutError ? 'timeout' : 'redis_error';
      if (err instanceof TimeoutError) {
        metrics?.onTimeout?.(labels);
      }
      metrics?.onDependencyFailure?.({ ...labels, errorType });

      if (policy.failureMode === RateLimitFailureMode.FAIL_OPEN) {
        metrics?.onFailOpen?.(labels);
        logger?.warn(
          { policyId: policy.policyId, scope: policy.scope, errorType },
          'rate limiter backend unavailable; allowing request under explicit FAIL_OPEN policy',
        );
        /** @type {import('../schemas/rate-limit-schema.js').RateLimitDecision} */
        const openDecision = {
          allowed: true,
          remainingTokens: policy.capacity,
          capacity: policy.capacity,
          retryAfterMs: 0,
          resetAfterMs: 0,
          reason: 'FAIL_OPEN',
          degraded: true,
        };
        return { decision: openDecision, headers: buildRateLimitHeaders(openDecision) };
      }

      metrics?.onFailClosed?.(labels);
      logger?.error(
        { policyId: policy.policyId, scope: policy.scope, errorType },
        'rate limiter backend unavailable; rejecting request under FAIL_CLOSED policy',
      );
      throw new RateLimiterUnavailableError('Rate limiter unavailable; failing closed.', err);
    }
  }

  return {
    checkRequest,
    getPolicy: (/** @type {string} */ id) => compiledPolicies.get(id) ?? null,
  };
}
