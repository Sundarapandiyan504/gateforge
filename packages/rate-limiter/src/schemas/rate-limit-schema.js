import { z } from 'zod';
import { identifierSchema } from '@gateforge/contracts';

/**
 * Supported quota identity scopes.
 */
export const RateLimitScope = Object.freeze({
  TENANT: 'TENANT',
  USER: 'USER',
  API_KEY: 'API_KEY',
  ROUTE: 'ROUTE',
  IP_ADDRESS: 'IP_ADDRESS',
});

/**
 * Explicit failure policy when Redis is unavailable or times out.
 */
export const RateLimitFailureMode = Object.freeze({
  FAIL_CLOSED: 'FAIL_CLOSED',
  FAIL_OPEN: 'FAIL_OPEN',
});

/**
 * Integer scaling factor (micro-tokens) used identically in Lua and JS
 * to eliminate accumulated floating-point drift during refills.
 */
export const TOKEN_SCALE = 1000;

export const rateLimitScopeSchema = z.enum([
  RateLimitScope.TENANT,
  RateLimitScope.USER,
  RateLimitScope.API_KEY,
  RateLimitScope.ROUTE,
  RateLimitScope.IP_ADDRESS,
]);

export const rateLimitFailureModeSchema = z.enum([
  RateLimitFailureMode.FAIL_CLOSED,
  RateLimitFailureMode.FAIL_OPEN,
]);

/**
 * Validated rate-limit policy schema.
 * Refill units: `refillRate` tokens added every `refillIntervalMs` milliseconds.
 */
export const rateLimitPolicySchema = z
  .object({
    policyId: identifierSchema,
    enabled: z.boolean().default(true),
    scope: rateLimitScopeSchema,
    capacity: z.number().int().min(1).max(1_000_000),
    refillRate: z.number().int().min(1).max(1_000_000),
    refillIntervalMs: z.number().int().min(100).max(86_400_000),
    requestCost: z.number().int().min(1).max(10_000).default(1),
    failureMode: rateLimitFailureModeSchema.default(RateLimitFailureMode.FAIL_CLOSED),
    operationTimeoutMs: z.number().int().min(50).max(5000).default(250),
  })
  .strict()
  .refine((policy) => policy.requestCost <= policy.capacity, {
    message: 'requestCost must not exceed capacity.',
    path: ['requestCost'],
  });

/**
 * @typedef {z.infer<typeof rateLimitScopeSchema>} RateLimitScopeName
 * @typedef {z.infer<typeof rateLimitFailureModeSchema>} RateLimitFailureModeName
 * @typedef {z.infer<typeof rateLimitPolicySchema>} RateLimitPolicy
 */

/**
 * @typedef {object} RateLimitDecision
 * @property {boolean} allowed
 * @property {number} remainingTokens
 * @property {number} capacity
 * @property {number} retryAfterMs
 * @property {number} resetAfterMs
 * @property {'ALLOWED' | 'RATE_LIMITED' | 'DISABLED' | 'FAIL_OPEN' | 'FAIL_CLOSED'} reason
 * @property {boolean} [degraded]
 */

/**
 * Observability callback hooks using bounded labels only (never raw principal IDs or API keys).
 * @typedef {object} RateLimitMetricsHooks
 * @property {(labels: { policyId: string, scope: string }) => void} [onCheck]
 * @property {(labels: { policyId: string, scope: string }) => void} [onAllowed]
 * @property {(labels: { policyId: string, scope: string, reason: string }) => void} [onRejected]
 * @property {(durationMs: number, labels: { policyId: string, scope: string }) => void} [onScriptDuration]
 * @property {(labels: { policyId: string, scope: string, errorType: string }) => void} [onDependencyFailure]
 * @property {(labels: { policyId: string, scope: string }) => void} [onFailOpen]
 * @property {(labels: { policyId: string, scope: string }) => void} [onFailClosed]
 * @property {() => void} [onScriptReload]
 * @property {(labels: { policyId: string, scope: string }) => void} [onTimeout]
 */

/**
 * Compute idle expiration TTL in milliseconds (2× full refill time, bounded [1s, 24h]).
 * When an idle bucket expires after at least full refill time, recreating it full is mathematically
 * equivalent to preserving it.
 * @param {RateLimitPolicy} policy
 * @returns {number}
 */
export function computeBucketTtlMs(policy) {
  const fullRefillMs = Math.ceil((policy.capacity / policy.refillRate) * policy.refillIntervalMs);
  return Math.min(Math.max(fullRefillMs * 2, 1000), 86_400_000);
}
