import { TOKEN_SCALE } from '../schemas/rate-limit-schema.js';

/**
 * @typedef {object} BucketState
 * @property {number} tokensScaled
 * @property {number} lastRefillMs
 */

/**
 * Pure deterministic integer micro-token bucket evaluator mirroring `scripts/token-bucket.lua`.
 * Used for unit tests, offline Policy Impact Preview simulation, and live/preview parity checks.
 * Never mutates Redis or reads wall-clock time implicitly.
 * @param {object} options
 * @param {import('../schemas/rate-limit-schema.js').RateLimitPolicy} options.policy
 * @param {BucketState | null} options.state
 * @param {number} options.nowMs
 * @returns {{ decision: import('../schemas/rate-limit-schema.js').RateLimitDecision, nextState: BucketState }}
 */
export function evaluateTokenBucket({ policy, state, nowMs }) {
  if (!policy.enabled) {
    return {
      decision: {
        allowed: true,
        remainingTokens: policy.capacity,
        capacity: policy.capacity,
        retryAfterMs: 0,
        resetAfterMs: 0,
        reason: 'DISABLED',
      },
      nextState: state ?? { tokensScaled: policy.capacity * TOKEN_SCALE, lastRefillMs: nowMs },
    };
  }

  const capacityScaled = policy.capacity * TOKEN_SCALE;
  const refillRateScaled = policy.refillRate * TOKEN_SCALE;
  const costScaled = policy.requestCost * TOKEN_SCALE;

  let currentTokens = state ? state.tokensScaled : capacityScaled;
  let lastRefillMs = state ? state.lastRefillMs : nowMs;

  if (state) {
    // Conservative backward clock protection
    const elapsedMs = Math.max(0, nowMs - lastRefillMs);
    if (elapsedMs > 0) {
      const added = Math.floor((elapsedMs * refillRateScaled) / policy.refillIntervalMs);
      if (added > 0) {
        currentTokens = Math.min(capacityScaled, currentTokens + added);
        const consumedMs = Math.floor((added * policy.refillIntervalMs) / refillRateScaled);
        lastRefillMs = lastRefillMs + consumedMs;
        if (currentTokens >= capacityScaled) {
          lastRefillMs = nowMs;
        }
      }
    }
  }

  if (currentTokens > capacityScaled) {
    currentTokens = capacityScaled;
  }

  let allowed = false;
  let retryAfterMs = 0;

  if (currentTokens >= costScaled) {
    allowed = true;
    currentTokens -= costScaled;
  } else {
    allowed = false;
    const deficit = costScaled - currentTokens;
    retryAfterMs = Math.ceil((deficit * policy.refillIntervalMs) / refillRateScaled);
  }

  const remainingToFull = capacityScaled - currentTokens;
  const resetAfterMs =
    remainingToFull > 0
      ? Math.ceil((remainingToFull * policy.refillIntervalMs) / refillRateScaled)
      : 0;

  return {
    decision: {
      allowed,
      remainingTokens: Math.floor(currentTokens / TOKEN_SCALE),
      capacity: policy.capacity,
      retryAfterMs,
      resetAfterMs,
      reason: allowed ? 'ALLOWED' : 'RATE_LIMITED',
    },
    nextState: {
      tokensScaled: currentTokens,
      lastRefillMs,
    },
  };
}
