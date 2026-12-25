export {
  RateLimitFailureMode,
  RateLimitScope,
  TOKEN_SCALE,
  computeBucketTtlMs,
  rateLimitFailureModeSchema,
  rateLimitPolicySchema,
  rateLimitScopeSchema,
} from './schemas/rate-limit-schema.js';
export { evaluateTokenBucket } from './algorithms/token-bucket.js';
export { buildRateLimitKey, hashQuotaSegment } from './identity/key-builder.js';
export { TokenBucketScriptExecutor, wrapIoRedisClient } from './redis/script-executor.js';
export { buildRateLimitHeaders, createRateLimiter } from './middleware/rate-limit.js';

/**
 * @typedef {import('./schemas/rate-limit-schema.js').RateLimitPolicy} RateLimitPolicy
 * @typedef {import('./schemas/rate-limit-schema.js').RateLimitDecision} RateLimitDecision
 * @typedef {import('./schemas/rate-limit-schema.js').RateLimitMetricsHooks} RateLimitMetricsHooks
 * @typedef {import('./algorithms/token-bucket.js').BucketState} BucketState
 * @typedef {import('./redis/script-executor.js').RedisScriptClient} RedisScriptClient
 */
