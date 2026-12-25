import { createHash } from 'node:crypto';

/**
 * Decision outcomes produced by the deterministic policy evaluator.
 */
export const Decision = Object.freeze({
  ALLOW: 'ALLOW',
  DENY: 'DENY',
});

/**
 * Supported authentication modes for a route.
 */
export const AuthMode = Object.freeze({
  PUBLIC: 'public',
  REQUIRED: 'required',
});

/**
 * Behavior when the distributed rate limiter backend is unavailable.
 */
export const OutagePolicy = Object.freeze({
  FAIL_CLOSED: 'fail_closed',
  FAIL_OPEN: 'fail_open',
});

const SAFE_METHODS = Object.freeze(new Set(['GET', 'HEAD', 'OPTIONS']));

/**
 * @typedef {object} RouteAuthConfig
 * @property {'public' | 'required'} mode
 * @property {string[]} roles
 */

/**
 * @typedef {object} RouteRetryConfig
 * @property {number} maxAttempts
 * @property {boolean} safeMethodsOnly
 */

/**
 * @typedef {object} RateLimitPolicy
 * @property {number} burst
 * @property {number} refillPerSecond
 * @property {'fail_closed' | 'fail_open'} outagePolicy
 */

/**
 * @typedef {object} UpstreamTarget
 * @property {string} url
 * @property {number} weight
 */

/**
 * @typedef {object} UpstreamPool
 * @property {UpstreamTarget[]} targets
 */

/**
 * @typedef {object} RouteConfig
 * @property {string} id
 * @property {string} host
 * @property {string} method
 * @property {string} pathPattern
 * @property {'exact' | 'param' | 'prefix'} matchType
 * @property {number} priority
 * @property {string} upstreamPool
 * @property {RouteAuthConfig} auth
 * @property {string} rateLimitPolicy
 * @property {RouteRetryConfig} retry
 */

/**
 * @typedef {object} GatewayConfig
 * @property {string} version
 * @property {Record<string, UpstreamPool>} upstreams
 * @property {Record<string, RateLimitPolicy>} rateLimits
 * @property {RouteConfig[]} routes
 */

/**
 * @typedef {object} SyntheticIdentity
 * @property {string} tenantId
 * @property {string} role
 */

/**
 * @typedef {object} SimulatedState
 * @property {number} remainingTokens
 * @property {boolean} redisAvailable
 */

/**
 * @typedef {object} FixtureRequest
 * @property {string} host
 * @property {string} method
 * @property {string} path
 * @property {SyntheticIdentity | null} identity
 * @property {SimulatedState} simulated
 */

/**
 * @typedef {object} FixtureExpected
 * @property {'ALLOW' | 'DENY'} decision
 * @property {number} statusCode
 * @property {string | null} [upstreamPool]
 * @property {number} [maxRetryAttempts]
 */

/**
 * @typedef {object} RequestFixture
 * @property {string} name
 * @property {boolean} mandatory
 * @property {FixtureRequest} request
 * @property {FixtureExpected} expected
 */

/**
 * @typedef {object} EvaluationDecision
 * @property {'ALLOW' | 'DENY'} decision
 * @property {number} statusCode
 * @property {string} reason
 * @property {string | null} routeId
 * @property {string | null} upstreamPool
 * @property {string | null} rateLimitPolicy
 * @property {RateLimitPolicy | null} rateLimitSnapshot
 * @property {number} maxRetryAttempts
 */

/**
 * Canonicalize an object recursively by sorting keys and compute its SHA-256 digest.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalDigest(value) {
  const canonicalJson = JSON.stringify(sortKeys(value));
  return createHash('sha256').update(canonicalJson).digest('hex');
}

/**
 * @param {unknown} value
 * @returns {unknown}
 */
function sortKeys(value) {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value !== null && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortKeys(/** @type {Record<string, unknown>} */ (value)[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Normalize a request path consistently for matching.
 * Rejects traversal or ambiguous encodings by returning null.
 * @param {string} rawPath
 * @returns {string | null}
 */
export function normalizePath(rawPath) {
  if (!rawPath.startsWith('/')) {
    return null;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (decoded.includes('..') || decoded.includes('//') || decoded.includes('\\')) {
    return null;
  }
  return decoded.length > 1 && decoded.endsWith('/') ? decoded.slice(0, -1) : decoded;
}

/**
 * Match a route pattern against a canonical path.
 * @param {RouteConfig} route
 * @param {string} path
 * @returns {boolean}
 */
function matchPath(route, path) {
  if (route.matchType === 'exact') {
    return route.pathPattern === path;
  }
  if (route.matchType === 'prefix') {
    const prefix = route.pathPattern.endsWith('/*')
      ? route.pathPattern.slice(0, -1)
      : route.pathPattern;
    return path.startsWith(prefix);
  }
  if (route.matchType === 'param') {
    const patternParts = route.pathPattern.split('/');
    const pathParts = path.split('/');
    if (patternParts.length !== pathParts.length) {
      return false;
    }
    return patternParts.every((part, idx) => part.startsWith(':') || part === pathParts[idx]);
  }
  return false;
}

/**
 * Pure deterministic policy evaluator shared across preview and live simulation.
 * Causes zero network calls and mutates zero external state.
 * @param {GatewayConfig} config
 * @param {FixtureRequest} request
 * @returns {EvaluationDecision}
 */
export function evaluatePolicy(config, request) {
  const path = normalizePath(request.path);
  if (path === null) {
    return {
      decision: Decision.DENY,
      statusCode: 400,
      reason: 'INVALID_PATH',
      routeId: null,
      upstreamPool: null,
      rateLimitPolicy: null,
      rateLimitSnapshot: null,
      maxRetryAttempts: 0,
    };
  }

  const orderedRoutes = [...config.routes].sort((a, b) => b.priority - a.priority);
  const method = request.method.toUpperCase();
  const route = orderedRoutes.find(
    (candidate) =>
      candidate.host === request.host &&
      candidate.method.toUpperCase() === method &&
      matchPath(candidate, path),
  );

  if (!route) {
    return {
      decision: Decision.DENY,
      statusCode: 404,
      reason: 'NO_ROUTE_MATCH',
      routeId: null,
      upstreamPool: null,
      rateLimitPolicy: null,
      rateLimitSnapshot: null,
      maxRetryAttempts: 0,
    };
  }

  const rateLimitSnapshot = config.rateLimits[route.rateLimitPolicy] ?? null;
  const maxRetryAttempts =
    route.retry.safeMethodsOnly && !SAFE_METHODS.has(method) ? 0 : route.retry.maxAttempts;

  if (route.auth.mode === AuthMode.REQUIRED) {
    if (!request.identity) {
      return {
        decision: Decision.DENY,
        statusCode: 401,
        reason: 'AUTH_REQUIRED',
        routeId: route.id,
        upstreamPool: route.upstreamPool,
        rateLimitPolicy: route.rateLimitPolicy,
        rateLimitSnapshot,
        maxRetryAttempts,
      };
    }
    if (route.auth.roles.length > 0 && !route.auth.roles.includes(request.identity.role)) {
      return {
        decision: Decision.DENY,
        statusCode: 403,
        reason: 'FORBIDDEN_ROLE',
        routeId: route.id,
        upstreamPool: route.upstreamPool,
        rateLimitPolicy: route.rateLimitPolicy,
        rateLimitSnapshot,
        maxRetryAttempts,
      };
    }
  }

  if (rateLimitSnapshot) {
    if (!request.simulated.redisAvailable) {
      if (rateLimitSnapshot.outagePolicy === OutagePolicy.FAIL_CLOSED) {
        return {
          decision: Decision.DENY,
          statusCode: 503,
          reason: 'RATE_LIMITER_UNAVAILABLE',
          routeId: route.id,
          upstreamPool: route.upstreamPool,
          rateLimitPolicy: route.rateLimitPolicy,
          rateLimitSnapshot,
          maxRetryAttempts,
        };
      }
    } else if (request.simulated.remainingTokens <= 0) {
      return {
        decision: Decision.DENY,
        statusCode: 429,
        reason: 'RATE_LIMIT_EXCEEDED',
        routeId: route.id,
        upstreamPool: route.upstreamPool,
        rateLimitPolicy: route.rateLimitPolicy,
        rateLimitSnapshot,
        maxRetryAttempts,
      };
    }
  }

  return {
    decision: Decision.ALLOW,
    statusCode: 200,
    reason: 'ALLOWED',
    routeId: route.id,
    upstreamPool: route.upstreamPool,
    rateLimitPolicy: route.rateLimitPolicy,
    rateLimitSnapshot,
    maxRetryAttempts,
  };
}
