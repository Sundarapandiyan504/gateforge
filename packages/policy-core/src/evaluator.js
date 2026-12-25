import { AuthMode, authorizeRequest } from '@gateforge/authentication';
import { MatchType } from '@gateforge/contracts';
import {
  buildCompiledSnapshot,
  canonicalizeRequestTarget,
  matchRoute,
  normalizeHost,
} from '@gateforge/routing';

/**
 * Auth mode strictness ranking used to detect authentication weakening regressions.
 */
const AUTH_MODE_STRICTNESS = Object.freeze({
  [AuthMode.PUBLIC]: 0,
  [AuthMode.JWT_OR_API_KEY]: 1,
  [AuthMode.API_KEY]: 2,
  [AuthMode.JWT]: 2,
});

/**
 * Adapt a Phase 0 PoC config object into a Phase 2 GatewaySnapshotConfig so both
 * the preview workflow and production routing engine share identical matching semantics.
 * @param {object} pocConfig
 * @param {string} pocConfig.version
 * @param {Record<string, { targets: { url: string, weight: number }[] }>} pocConfig.upstreams
 * @param {Array<{
 *   id: string,
 *   host: string,
 *   method: string,
 *   pathPattern: string,
 *   matchType: 'exact' | 'param' | 'prefix',
 *   priority: number,
 *   upstreamPool: string,
 *   auth: { mode: string, roles: string[] },
 *   rateLimitPolicy: string,
 * }>} pocConfig.routes
 * @returns {import('@gateforge/contracts').GatewaySnapshotConfig}
 */
export function adaptPocConfigToSnapshot(pocConfig) {
  /** @type {import('@gateforge/contracts').UpstreamConfig[]} */
  const upstreams = Object.entries(pocConfig.upstreams).map(([id, pool]) => ({
    id,
    baseUrl: pool.targets[0]?.url ?? 'http://invalid.local',
    enabled: true,
    timeoutMs: 5000,
    connectTimeoutMs: 2000,
    maxConnections: 32,
    keepAliveTimeoutMs: 30000,
  }));

  /** @type {import('@gateforge/contracts').RouteConfig[]} */
  const routes = pocConfig.routes.map((route) => {
    const matchType =
      route.matchType === 'prefix' && route.pathPattern.endsWith('/*')
        ? MatchType.WILDCARD
        : route.matchType;
    return {
      id: route.id,
      name: route.id,
      enabled: true,
      methods: [/** @type {import('@gateforge/contracts').HttpMethodName} */ (route.method)],
      host: route.host,
      matchType,
      pathPattern: route.pathPattern,
      priority: route.priority,
      upstreamId: route.upstreamPool,
      policyRefs: {
        auth: route.auth.mode,
        rateLimit: route.rateLimitPolicy,
      },
    };
  });

  return {
    version: pocConfig.version,
    defaults: {
      requestTimeoutMs: 5000,
      connectTimeoutMs: 2000,
      maxBodyBytes: 1024 * 1024,
      allowedUpstreamOrigins: [],
      trustProxyHeaders: false,
    },
    upstreams,
    routes,
  };
}

/**
 * Pure route-resolution evaluator backed directly by @gateforge/routing.
 * Zero I/O, zero side effects; used by both gateway parity checks and future Policy Impact Preview.
 * @param {import('@gateforge/routing').CompiledGatewaySnapshot} snapshot
 * @param {{ host: string, method: string, path: string }} request
 * @returns {{
 *   statusCode: number,
 *   reason: string,
 *   routeId: string | null,
 *   upstreamId: string | null,
 *   authPolicyRef: string | null,
 *   params: Record<string, string>,
 * }}
 */
export function evaluateRouteDecision(snapshot, request) {
  const host = normalizeHost(request.host);
  if (host === null) {
    return {
      statusCode: 400,
      reason: 'INVALID_HOST',
      routeId: null,
      upstreamId: null,
      authPolicyRef: null,
      params: {},
    };
  }
  const target = canonicalizeRequestTarget(request.path);
  if (!target.ok) {
    return {
      statusCode: 400,
      reason: target.reason,
      routeId: null,
      upstreamId: null,
      authPolicyRef: null,
      params: {},
    };
  }
  const match = matchRoute(snapshot.routeIndex, {
    host,
    method: request.method,
    canonicalPath: target.canonicalPath,
  });
  if (match.kind === 'not_found') {
    return {
      statusCode: 404,
      reason: 'NO_ROUTE_MATCH',
      routeId: null,
      upstreamId: null,
      authPolicyRef: null,
      params: {},
    };
  }
  if (match.kind === 'method_not_allowed') {
    return {
      statusCode: 405,
      reason: 'METHOD_NOT_ALLOWED',
      routeId: null,
      upstreamId: null,
      authPolicyRef: null,
      params: {},
    };
  }
  return {
    statusCode: 200,
    reason: 'ROUTE_MATCHED',
    routeId: match.route.id,
    upstreamId: match.route.upstreamId,
    authPolicyRef: match.route.policyRefs.auth ?? null,
    params: match.params,
  };
}

/**
 * Evaluate route + authorization policy using the exact same deterministic authorizer
 * used by the live gateway.
 * @param {object} options
 * @param {import('@gateforge/routing').CompiledGatewaySnapshot} options.snapshot
 * @param {Readonly<Record<string, import('@gateforge/authentication').RouteAuthPolicy>>} options.authPolicies
 * @param {{ host: string, method: string, path: string, authContext: Readonly<import('@gateforge/authentication').AuthContext> | null }} options.request
 */
export function evaluateAuthorizedRouteDecision({ snapshot, authPolicies, request }) {
  const routeResult = evaluateRouteDecision(snapshot, request);
  if (routeResult.statusCode !== 200) {
    return {
      decision: /** @type {'DENY'} */ ('DENY'),
      ...routeResult,
    };
  }

  const policy = routeResult.authPolicyRef ? authPolicies[routeResult.authPolicyRef] : undefined;
  const authz = authorizeRequest(policy, request.authContext);
  return {
    decision: authz.decision,
    statusCode: authz.statusCode,
    reason: authz.reason,
    routeId: routeResult.routeId,
    upstreamId: routeResult.upstreamId,
    authPolicyRef: routeResult.authPolicyRef,
    params: routeResult.params,
  };
}

/**
 * @typedef {object} AuthRegressionFinding
 * @property {string} type
 * @property {'CRITICAL' | 'HIGH'} severity
 * @property {string} scope
 * @property {string} message
 */

/**
 * Compare base and candidate route authorization policies and synthetic fixtures to detect
 * auth regressions (public exposure, role/scope removal, cross-tenant allow, auth mode weakening).
 * @param {object} options
 * @param {import('@gateforge/routing').CompiledGatewaySnapshot} options.baseSnapshot
 * @param {Readonly<Record<string, import('@gateforge/authentication').RouteAuthPolicy>>} options.baseAuthPolicies
 * @param {import('@gateforge/routing').CompiledGatewaySnapshot} options.candidateSnapshot
 * @param {Readonly<Record<string, import('@gateforge/authentication').RouteAuthPolicy>>} options.candidateAuthPolicies
 * @param {Array<{
 *   name: string,
 *   request: { host: string, method: string, path: string, authContext: Readonly<import('@gateforge/authentication').AuthContext> | null },
 *   expected: { decision: 'ALLOW' | 'DENY', statusCode: number },
 * }>} options.fixtures
 * @returns {{ activationEligible: boolean, regressions: AuthRegressionFinding[] }}
 */
export function compareAuthorizationImpact({
  baseSnapshot,
  baseAuthPolicies,
  candidateSnapshot,
  candidateAuthPolicies,
  fixtures,
}) {
  /** @type {AuthRegressionFinding[]} */
  const regressions = [];

  for (const [policyName, basePolicy] of Object.entries(baseAuthPolicies)) {
    const candidatePolicy = candidateAuthPolicies[policyName];
    if (!candidatePolicy) {
      regressions.push({
        type: 'AUTH_POLICY_REMOVED',
        severity: 'CRITICAL',
        scope: `authPolicies.${policyName}`,
        message: `Auth policy "${policyName}" was removed.`,
      });
      continue;
    }

    if (basePolicy.mode !== AuthMode.PUBLIC && candidatePolicy.mode === AuthMode.PUBLIC) {
      regressions.push({
        type: 'PROTECTED_BECAME_PUBLIC',
        severity: 'CRITICAL',
        scope: `authPolicies.${policyName}`,
        message: `Auth mode weakened from ${basePolicy.mode} to PUBLIC.`,
      });
    } else if (AUTH_MODE_STRICTNESS[candidatePolicy.mode] < AUTH_MODE_STRICTNESS[basePolicy.mode]) {
      regressions.push({
        type: 'AUTH_MODE_WEAKENED',
        severity: 'HIGH',
        scope: `authPolicies.${policyName}`,
        message: `Auth mode weakened from ${basePolicy.mode} to ${candidatePolicy.mode}.`,
      });
    }

    const removedRoles = basePolicy.requiredRoles.filter(
      (r) => !candidatePolicy.requiredRoles.includes(r),
    );
    if (basePolicy.requiredRoles.length > 0 && removedRoles.length > 0) {
      regressions.push({
        type: 'REQUIRED_ROLE_REMOVED',
        severity: 'HIGH',
        scope: `authPolicies.${policyName}`,
        message: `Required role(s) removed: ${removedRoles.join(', ')}.`,
      });
    }

    const removedScopes = basePolicy.requiredScopes.filter(
      (s) => !candidatePolicy.requiredScopes.includes(s),
    );
    if (basePolicy.requiredScopes.length > 0 && removedScopes.length > 0) {
      regressions.push({
        type: 'REQUIRED_SCOPE_REMOVED',
        severity: 'HIGH',
        scope: `authPolicies.${policyName}`,
        message: `Required scope(s) removed: ${removedScopes.join(', ')}.`,
      });
    }

    if (basePolicy.allowedTenants.length > 0 && candidatePolicy.allowedTenants.length === 0) {
      regressions.push({
        type: 'TENANT_ISOLATION_REMOVED',
        severity: 'CRITICAL',
        scope: `authPolicies.${policyName}`,
        message: `Tenant allowlist was removed (cross-tenant access now permitted).`,
      });
    } else {
      const addedTenants = candidatePolicy.allowedTenants.filter(
        (t) => !basePolicy.allowedTenants.includes(t),
      );
      if (basePolicy.allowedTenants.length > 0 && addedTenants.length > 0) {
        regressions.push({
          type: 'TENANT_ALLOWLIST_EXPANDED',
          severity: 'HIGH',
          scope: `authPolicies.${policyName}`,
          message: `Unexpected tenant(s) added: ${addedTenants.join(', ')}.`,
        });
      }
    }
  }

  for (const fixture of fixtures) {
    const baseDecision = evaluateAuthorizedRouteDecision({
      snapshot: baseSnapshot,
      authPolicies: baseAuthPolicies,
      request: fixture.request,
    });
    const candidateDecision = evaluateAuthorizedRouteDecision({
      snapshot: candidateSnapshot,
      authPolicies: candidateAuthPolicies,
      request: fixture.request,
    });

    if (baseDecision.decision === 'DENY' && candidateDecision.decision === 'ALLOW') {
      regressions.push({
        type: 'AUTH_BYPASS',
        severity: 'CRITICAL',
        scope: fixture.name,
        message: `Previously denied (${baseDecision.statusCode} ${baseDecision.reason}) became ALLOW (${candidateDecision.statusCode}).`,
      });
    }
    if (
      candidateDecision.decision !== fixture.expected.decision ||
      candidateDecision.statusCode !== fixture.expected.statusCode
    ) {
      regressions.push({
        type: 'MANDATORY_EXPECTATION_FAILED',
        severity: 'CRITICAL',
        scope: fixture.name,
        message: `Expected ${fixture.expected.decision}(${fixture.expected.statusCode}) but got ${candidateDecision.decision}(${candidateDecision.statusCode} ${candidateDecision.reason}).`,
      });
    }
  }

  return {
    activationEligible: regressions.length === 0,
    regressions,
  };
}

/**
 * Compile a raw config into an immutable policy snapshot without SSRF checks (offline mode).
 * @param {unknown} rawConfig
 * @returns {import('@gateforge/routing').CompiledGatewaySnapshot}
 */
export function compilePolicySnapshot(rawConfig) {
  return buildCompiledSnapshot(rawConfig);
}
