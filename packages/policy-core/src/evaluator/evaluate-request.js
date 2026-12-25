import { AuthMode, authorizeRequest } from '@gateforge/authentication';
import { RateLimitFailureMode, evaluateTokenBucket } from '@gateforge/rate-limiter';
import { isRetryEligible } from '@gateforge/resilience';
import { evaluateRouteDecision } from '../evaluator.js';

/**
 * @typedef {object} NormalizedDecision
 * @property {string} fixtureId
 * @property {boolean} allowed
 * @property {number} statusCode
 * @property {string | null} routeId
 * @property {string | null} upstreamId
 * @property {string | null} authPolicyRef
 * @property {boolean} authenticationRequired
 * @property {boolean} authorizationAllowed
 * @property {'ALLOW' | 'DENY' | 'UNAVAILABLE' | 'NOT_APPLICABLE'} rateLimitDecision
 * @property {boolean} retryEligible
 * @property {string[]} reasonCodes
 */

/**
 * Build a frozen simulated AuthContext from a fixture identity.
 * Explicitly synthetic: never used for real signature verification.
 * @param {import('../fixtures/fixture-schema.js').RequestFixture['identity']} identity
 * @param {number} evalTimeMs
 * @returns {Readonly<import('@gateforge/authentication').AuthContext> | null}
 */
function toSimulatedAuthContext(identity, evalTimeMs) {
  if (!identity.authenticated) {
    return null;
  }
  const nowIso = new Date(evalTimeMs).toISOString();
  return Object.freeze({
    authenticationType: identity.authenticationType,
    principalId: identity.principalId ?? `sim-${identity.tenantId}`,
    userId: identity.userId ?? null,
    tenantId: identity.tenantId,
    credentialId: identity.credentialId ?? 'sim-credential',
    roles: Object.freeze([...identity.roles]),
    scopes: Object.freeze([...identity.scopes]),
    authenticatedAt: nowIso,
    expiresAt: new Date(evalTimeMs + 3_600_000).toISOString(),
  });
}

/**
 * Pure offline policy evaluator reusing @gateforge/routing, @gateforge/authentication,
 * @gateforge/rate-limiter, and @gateforge/resilience.
 * Zero network I/O, zero Redis mutations, zero side effects.
 * @param {object} input
 * @param {import('@gateforge/routing').CompiledGatewaySnapshot} input.snapshot
 * @param {Readonly<Record<string, import('@gateforge/authentication').RouteAuthPolicy>>} input.authPolicies
 * @param {Readonly<Record<string, import('@gateforge/rate-limiter').RateLimitPolicy>>} input.rateLimitPolicies
 * @param {Readonly<Record<string, import('../resilience-impact.js').ResiliencePolicySnapshot>>} [input.resiliencePools]
 * @param {import('../fixtures/fixture-schema.js').RequestFixture} input.fixture
 * @param {number} [input.evalTimeMs]
 * @returns {NormalizedDecision}
 */
export function evaluateFixtureRequest({
  snapshot,
  authPolicies,
  rateLimitPolicies,
  resiliencePools = {},
  fixture,
  evalTimeMs = 1_700_000_000_000,
}) {
  /** @type {string[]} */
  const reasonCodes = [];
  const routeResult = evaluateRouteDecision(snapshot, {
    host: fixture.request.host,
    method: fixture.request.method,
    path: fixture.request.path,
  });

  if (routeResult.statusCode !== 200 || !routeResult.routeId) {
    reasonCodes.push(routeResult.reason);
    return {
      fixtureId: fixture.id,
      allowed: false,
      statusCode: routeResult.statusCode,
      routeId: routeResult.routeId,
      upstreamId: routeResult.upstreamId,
      authPolicyRef: routeResult.authPolicyRef,
      authenticationRequired: false,
      authorizationAllowed: false,
      rateLimitDecision: 'NOT_APPLICABLE',
      retryEligible: false,
      reasonCodes,
    };
  }

  const route = snapshot.routeIndex.allRoutes.find((r) => r.id === routeResult.routeId) ?? null;
  const authPolicy = routeResult.authPolicyRef
    ? authPolicies[routeResult.authPolicyRef]
    : undefined;
  const authenticationRequired = authPolicy ? authPolicy.mode !== AuthMode.PUBLIC : false;
  const authContext = toSimulatedAuthContext(fixture.identity, evalTimeMs);

  const authz = authorizeRequest(authPolicy, authContext);
  if (authz.decision !== 'ALLOW') {
    reasonCodes.push(authz.reason);
    return {
      fixtureId: fixture.id,
      allowed: false,
      statusCode: authz.statusCode,
      routeId: routeResult.routeId,
      upstreamId: routeResult.upstreamId,
      authPolicyRef: routeResult.authPolicyRef,
      authenticationRequired,
      authorizationAllowed: false,
      rateLimitDecision: 'NOT_APPLICABLE',
      retryEligible: false,
      reasonCodes,
    };
  }

  /** @type {'ALLOW' | 'DENY' | 'UNAVAILABLE' | 'NOT_APPLICABLE'} */
  let rateLimitDecision = 'NOT_APPLICABLE';
  const rateLimitRef = route?.policyRefs.rateLimit;
  if (rateLimitRef) {
    const rlPolicy = rateLimitPolicies[rateLimitRef];
    if (!rlPolicy) {
      rateLimitDecision = 'UNAVAILABLE';
      reasonCodes.push('RATE_LIMIT_POLICY_MISSING');
      return {
        fixtureId: fixture.id,
        allowed: false,
        statusCode: 503,
        routeId: routeResult.routeId,
        upstreamId: routeResult.upstreamId,
        authPolicyRef: routeResult.authPolicyRef,
        authenticationRequired,
        authorizationAllowed: true,
        rateLimitDecision,
        retryEligible: false,
        reasonCodes,
      };
    }

    if (rlPolicy.enabled) {
      const redisAvailable = fixture.rateLimitState?.redisAvailable ?? true;
      if (!redisAvailable) {
        if (rlPolicy.failureMode === RateLimitFailureMode.FAIL_CLOSED) {
          rateLimitDecision = 'UNAVAILABLE';
          reasonCodes.push('RATE_LIMITER_UNAVAILABLE_FAIL_CLOSED');
          return {
            fixtureId: fixture.id,
            allowed: false,
            statusCode: 503,
            routeId: routeResult.routeId,
            upstreamId: routeResult.upstreamId,
            authPolicyRef: routeResult.authPolicyRef,
            authenticationRequired,
            authorizationAllowed: true,
            rateLimitDecision,
            retryEligible: false,
            reasonCodes,
          };
        }
        rateLimitDecision = 'ALLOW';
        reasonCodes.push('RATE_LIMITER_DEGRADED_FAIL_OPEN');
      } else {
        const initialTokens = fixture.rateLimitState?.remainingTokens;
        const elapsedMs = fixture.rateLimitState?.elapsedMs ?? 0;
        const bucket = evaluateTokenBucket({
          policy: rlPolicy,
          state:
            initialTokens === undefined
              ? null
              : {
                  tokensScaled: Math.round(initialTokens * 1000),
                  lastRefillMs: evalTimeMs - elapsedMs,
                },
          nowMs: evalTimeMs,
        });
        if (!bucket.decision.allowed) {
          rateLimitDecision = 'DENY';
          reasonCodes.push('RATE_LIMITED');
          return {
            fixtureId: fixture.id,
            allowed: false,
            statusCode: 429,
            routeId: routeResult.routeId,
            upstreamId: routeResult.upstreamId,
            authPolicyRef: routeResult.authPolicyRef,
            authenticationRequired,
            authorizationAllowed: true,
            rateLimitDecision,
            retryEligible: false,
            reasonCodes,
          };
        }
        rateLimitDecision = 'ALLOW';
      }
    }
  }

  const pool = routeResult.upstreamId ? resiliencePools[routeResult.upstreamId] : undefined;
  const retryEligible = pool
    ? isRetryEligible({
        enabled: pool.retryMaxAttempts > 1,
        attempt: 1,
        maxAttempts: Math.max(1, pool.retryMaxAttempts),
        method: fixture.request.method,
        allowNonIdempotent: pool.retryAllowNonIdempotent,
        bodyReplayable: fixture.request.replayable,
        responseStarted: false,
        clientAborted: false,
        remainingDeadlineMs: pool.requestDeadlineMs,
        errorCode: 'ECONNREFUSED',
      }).eligible
    : false;

  reasonCodes.push('ALLOWED');
  return {
    fixtureId: fixture.id,
    allowed: true,
    statusCode: 200,
    routeId: routeResult.routeId,
    upstreamId: routeResult.upstreamId,
    authPolicyRef: routeResult.authPolicyRef,
    authenticationRequired,
    authorizationAllowed: true,
    rateLimitDecision,
    retryEligible,
    reasonCodes,
  };
}
