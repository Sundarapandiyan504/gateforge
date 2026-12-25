import { AuthMode } from '@gateforge/authentication';
import { compareRateLimitImpact } from '../rate-limit-impact.js';
import { compareResilienceImpact } from '../resilience-impact.js';
import { Severity } from '../risk/blocking-policy.js';

export const RegressionCode = Object.freeze({
  // Authentication
  AUTH_BYPASS: 'AUTH_BYPASS',
  AUTHENTICATION_REMOVED: 'AUTHENTICATION_REMOVED',
  AUTH_MODE_WEAKENED: 'AUTH_MODE_WEAKENED',
  JWT_ISSUER_VALIDATION_REMOVED: 'JWT_ISSUER_VALIDATION_REMOVED',
  JWT_AUDIENCE_VALIDATION_REMOVED: 'JWT_AUDIENCE_VALIDATION_REMOVED',
  API_KEY_REQUIREMENT_REMOVED: 'API_KEY_REQUIREMENT_REMOVED',
  // Authorization
  ROLE_REQUIREMENT_REMOVED: 'ROLE_REQUIREMENT_REMOVED',
  SCOPE_REQUIREMENT_REMOVED: 'SCOPE_REQUIREMENT_REMOVED',
  CROSS_TENANT_ACCESS_EXPANDED: 'CROSS_TENANT_ACCESS_EXPANDED',
  PUBLIC_ENDPOINT_EXPOSURE: 'PUBLIC_ENDPOINT_EXPOSURE',
  UNEXPECTED_ACCESS_GRANTED: 'UNEXPECTED_ACCESS_GRANTED',
  UNEXPECTED_ACCESS_DENIED: 'UNEXPECTED_ACCESS_DENIED',
  // Routing
  ROUTE_CHANGED: 'ROUTE_CHANGED',
  ROUTE_REMOVED: 'ROUTE_REMOVED',
  ROUTE_SHADOWED: 'ROUTE_SHADOWED',
  UPSTREAM_CHANGED: 'UPSTREAM_CHANGED',
  METHOD_ACCESS_EXPANDED: 'METHOD_ACCESS_EXPANDED',
  PATH_REWRITE_CHANGED: 'PATH_REWRITE_CHANGED',
  // Rate limiting
  RATE_LIMIT_REMOVED: 'RATE_LIMIT_REMOVED',
  QUOTA_WEAKENED: 'QUOTA_WEAKENED',
  RATE_LIMIT_SCOPE_CHANGED: 'RATE_LIMIT_SCOPE_CHANGED',
  REQUEST_COST_REDUCED: 'REQUEST_COST_REDUCED',
  FAIL_MODE_WEAKENED: 'FAIL_MODE_WEAKENED',
  // Resilience
  HEALTH_CHECK_DISABLED: 'HEALTH_CHECK_DISABLED',
  CIRCUIT_BREAKER_DISABLED: 'CIRCUIT_BREAKER_DISABLED',
  RETRY_COUNT_INCREASED: 'RETRY_COUNT_INCREASED',
  UNSAFE_RETRY_ENABLED: 'UNSAFE_RETRY_ENABLED',
  REQUEST_DEADLINE_CHANGED: 'REQUEST_DEADLINE_CHANGED',
  UPSTREAM_INSTANCE_REMOVED: 'UPSTREAM_INSTANCE_REMOVED',
  TRAFFIC_WEIGHT_CHANGED: 'TRAFFIC_WEIGHT_CHANGED',
  // Fixture and evidence
  MANDATORY_EXPECTATION_FAILED: 'MANDATORY_EXPECTATION_FAILED',
  INVALID_FIXTURE: 'INVALID_FIXTURE',
  INSUFFICIENT_FIXTURE_COVERAGE: 'INSUFFICIENT_FIXTURE_COVERAGE',
  BASELINE_UNAVAILABLE: 'BASELINE_UNAVAILABLE',
  EVALUATION_INCOMPLETE: 'EVALUATION_INCOMPLETE',
});

const AUTH_RANK = Object.freeze({
  [AuthMode.PUBLIC]: 0,
  [AuthMode.JWT_OR_API_KEY]: 1,
  [AuthMode.API_KEY]: 2,
  [AuthMode.JWT]: 2,
});

/**
 * Deduplicate findings deterministically by (code, routeId, fixtureId, scope).
 * @param {import('../risk/blocking-policy.js').PreviewFinding[]} findings
 * @returns {import('../risk/blocking-policy.js').PreviewFinding[]}
 */
export function deduplicateFindings(findings) {
  const seen = new Set();
  /** @type {import('../risk/blocking-policy.js').PreviewFinding[]} */
  const out = [];
  for (const f of findings) {
    const key = `${f.code}|${f.routeId ?? ''}|${f.fixtureId ?? ''}|${f.scope}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(f);
  }
  out.sort((a, b) =>
    `${a.severity}|${a.code}|${a.scope}|${a.fixtureId ?? ''}`.localeCompare(
      `${b.severity}|${b.code}|${b.scope}|${b.fixtureId ?? ''}`,
    ),
  );
  return out;
}

/**
 * Detect structural config-level regressions across auth, authz, routing, rate limits, and resilience.
 * @param {object} input
 * @param {import('@gateforge/routing').CompiledGatewaySnapshot} input.baseSnapshot
 * @param {import('@gateforge/routing').CompiledGatewaySnapshot} input.candidateSnapshot
 * @param {Readonly<Record<string, import('@gateforge/authentication').RouteAuthPolicy>>} input.baseAuthPolicies
 * @param {Readonly<Record<string, import('@gateforge/authentication').RouteAuthPolicy>>} input.candidateAuthPolicies
 * @param {Readonly<Record<string, import('@gateforge/rate-limiter').RateLimitPolicy>>} input.baseRateLimitPolicies
 * @param {Readonly<Record<string, import('@gateforge/rate-limiter').RateLimitPolicy>>} input.candidateRateLimitPolicies
 * @param {Readonly<Record<string, import('../resilience-impact.js').ResiliencePolicySnapshot>>} input.baseResiliencePools
 * @param {Readonly<Record<string, import('../resilience-impact.js').ResiliencePolicySnapshot>>} input.candidateResiliencePools
 * @param {readonly string[]} [input.approvedIncreasePolicyIds]
 * @param {readonly string[]} [input.approvedPoolIds]
 * @returns {import('../risk/blocking-policy.js').PreviewFinding[]}
 */
export function detectConfigRegressions({
  baseSnapshot,
  candidateSnapshot,
  baseAuthPolicies,
  candidateAuthPolicies,
  baseRateLimitPolicies,
  candidateRateLimitPolicies,
  baseResiliencePools,
  candidateResiliencePools,
  approvedIncreasePolicyIds = [],
  approvedPoolIds = [],
}) {
  /** @type {import('../risk/blocking-policy.js').PreviewFinding[]} */
  const findings = [];

  // 1. Auth & Authz policy checks
  for (const [name, base] of Object.entries(baseAuthPolicies)) {
    const cand = candidateAuthPolicies[name];
    if (!cand) {
      findings.push({
        code: RegressionCode.AUTHENTICATION_REMOVED,
        severity: Severity.CRITICAL,
        blocking: true,
        routeId: null,
        fixtureId: null,
        scope: `authPolicies.${name}`,
        message: `Authentication policy "${name}" was removed.`,
        recommendation: `Restore authentication policy "${name}".`,
        baseline: { mode: base.mode },
        candidate: null,
      });
      continue;
    }

    if (base.mode !== AuthMode.PUBLIC && cand.mode === AuthMode.PUBLIC) {
      findings.push({
        code: RegressionCode.PUBLIC_ENDPOINT_EXPOSURE,
        severity: Severity.CRITICAL,
        blocking: true,
        routeId: null,
        fixtureId: null,
        scope: `authPolicies.${name}`,
        message: `Policy "${name}" weakened from ${base.mode} to PUBLIC.`,
        recommendation: `Restore ${base.mode} requirement on "${name}".`,
        baseline: { mode: base.mode },
        candidate: { mode: cand.mode },
      });
    } else if (AUTH_RANK[cand.mode] < AUTH_RANK[base.mode]) {
      findings.push({
        code:
          base.mode === AuthMode.API_KEY
            ? RegressionCode.API_KEY_REQUIREMENT_REMOVED
            : RegressionCode.AUTH_MODE_WEAKENED,
        severity: Severity.HIGH,
        blocking: true,
        routeId: null,
        fixtureId: null,
        scope: `authPolicies.${name}`,
        message: `Policy "${name}" auth mode weakened from ${base.mode} to ${cand.mode}.`,
        recommendation: `Confirm whether relaxing "${name}" from ${base.mode} to ${cand.mode} is intended.`,
        baseline: { mode: base.mode },
        candidate: { mode: cand.mode },
      });
    }

    const removedRoles = base.requiredRoles.filter((r) => !cand.requiredRoles.includes(r));
    if (removedRoles.length > 0) {
      findings.push({
        code: RegressionCode.ROLE_REQUIREMENT_REMOVED,
        severity: Severity.HIGH,
        blocking: true,
        routeId: null,
        fixtureId: null,
        scope: `authPolicies.${name}`,
        message: `Required role(s) removed from "${name}": ${removedRoles.join(', ')}.`,
        recommendation: `Restore required role(s): ${removedRoles.join(', ')}.`,
        baseline: { requiredRoles: base.requiredRoles },
        candidate: { requiredRoles: cand.requiredRoles },
      });
    }

    const removedScopes = base.requiredScopes.filter((s) => !cand.requiredScopes.includes(s));
    if (removedScopes.length > 0) {
      findings.push({
        code: RegressionCode.SCOPE_REQUIREMENT_REMOVED,
        severity: Severity.HIGH,
        blocking: true,
        routeId: null,
        fixtureId: null,
        scope: `authPolicies.${name}`,
        message: `Required scope(s) removed from "${name}": ${removedScopes.join(', ')}.`,
        recommendation: `Restore required scope(s): ${removedScopes.join(', ')}.`,
        baseline: { requiredScopes: base.requiredScopes },
        candidate: { requiredScopes: cand.requiredScopes },
      });
    }

    if (base.allowedTenants.length > 0 && cand.allowedTenants.length === 0) {
      findings.push({
        code: RegressionCode.CROSS_TENANT_ACCESS_EXPANDED,
        severity: Severity.CRITICAL,
        blocking: true,
        routeId: null,
        fixtureId: null,
        scope: `authPolicies.${name}`,
        message: `Tenant allowlist removed from "${name}", allowing cross-tenant access.`,
        recommendation: `Restore tenant isolation allowlist on "${name}".`,
        baseline: { allowedTenants: base.allowedTenants },
        candidate: { allowedTenants: cand.allowedTenants },
      });
    } else {
      const addedTenants = cand.allowedTenants.filter((t) => !base.allowedTenants.includes(t));
      if (base.allowedTenants.length > 0 && addedTenants.length > 0) {
        findings.push({
          code: RegressionCode.CROSS_TENANT_ACCESS_EXPANDED,
          severity: Severity.CRITICAL,
          blocking: true,
          routeId: null,
          fixtureId: null,
          scope: `authPolicies.${name}`,
          message: `Unexpected tenant(s) added to "${name}": ${addedTenants.join(', ')}.`,
          recommendation: `Verify cross-tenant allowlist expansion for: ${addedTenants.join(', ')}.`,
          baseline: { allowedTenants: base.allowedTenants },
          candidate: { allowedTenants: cand.allowedTenants },
        });
      }
    }
  }

  // 2. Routing config diffs
  const candRoutesById = new Map(candidateSnapshot.routeIndex.allRoutes.map((r) => [r.id, r]));
  for (const baseRoute of baseSnapshot.routeIndex.allRoutes) {
    const candRoute = candRoutesById.get(baseRoute.id);
    if (!candRoute) {
      findings.push({
        code: RegressionCode.ROUTE_REMOVED,
        severity: Severity.HIGH,
        blocking: false,
        routeId: baseRoute.id,
        fixtureId: null,
        scope: `routes.${baseRoute.id}`,
        message: `Route "${baseRoute.id}" (${baseRoute.normalizedPattern}) was removed.`,
        recommendation: `Confirm intentional removal of route "${baseRoute.id}".`,
        baseline: {
          pathPattern: baseRoute.normalizedPattern,
          upstreamId: baseRoute.upstreamId,
        },
        candidate: null,
      });
      continue;
    }
    if (candRoute.upstreamId !== baseRoute.upstreamId) {
      findings.push({
        code: RegressionCode.UPSTREAM_CHANGED,
        severity: Severity.HIGH,
        blocking: false,
        routeId: baseRoute.id,
        fixtureId: null,
        scope: `routes.${baseRoute.id}`,
        message: `Route "${baseRoute.id}" upstream changed from "${baseRoute.upstreamId}" to "${candRoute.upstreamId}".`,
        recommendation: `Verify target upstream "${candRoute.upstreamId}" is authorized for "${baseRoute.id}".`,
        baseline: { upstreamId: baseRoute.upstreamId },
        candidate: { upstreamId: candRoute.upstreamId },
      });
    }
    const addedMethods = [...candRoute.methods].filter((m) => !baseRoute.methods.has(m));
    if (addedMethods.length > 0) {
      findings.push({
        code: RegressionCode.METHOD_ACCESS_EXPANDED,
        severity: Severity.MEDIUM,
        blocking: false,
        routeId: baseRoute.id,
        fixtureId: null,
        scope: `routes.${baseRoute.id}`,
        message: `Route "${baseRoute.id}" added HTTP method(s): ${addedMethods.join(', ')}.`,
        recommendation: `Verify authorization and rate limits cover added methods: ${addedMethods.join(', ')}.`,
        baseline: { methods: [...baseRoute.methods] },
        candidate: { methods: [...candRoute.methods] },
      });
    }
    if (baseRoute.policyRefs.rateLimit && !candRoute.policyRefs.rateLimit) {
      findings.push({
        code: RegressionCode.RATE_LIMIT_REMOVED,
        severity: Severity.HIGH,
        blocking: true,
        routeId: baseRoute.id,
        fixtureId: null,
        scope: `routes.${baseRoute.id}`,
        message: `Rate-limit policy "${baseRoute.policyRefs.rateLimit}" was detached from route "${baseRoute.id}".`,
        recommendation: `Reattach mandatory rate-limit policy "${baseRoute.policyRefs.rateLimit}".`,
        baseline: { rateLimit: baseRoute.policyRefs.rateLimit },
        candidate: { rateLimit: null },
      });
    }
    if (baseRoute.policyRefs.auth && !candRoute.policyRefs.auth) {
      findings.push({
        code: RegressionCode.AUTH_BYPASS,
        severity: Severity.CRITICAL,
        blocking: true,
        routeId: baseRoute.id,
        fixtureId: null,
        scope: `routes.${baseRoute.id}`,
        message: `Auth policy "${baseRoute.policyRefs.auth}" was detached from route "${baseRoute.id}".`,
        recommendation: `Restore mandatory auth policy "${baseRoute.policyRefs.auth}".`,
        baseline: { auth: baseRoute.policyRefs.auth },
        candidate: { auth: null },
      });
    }
  }

  // 3. Reuse rate-limit impact comparison
  const rlImpact = compareRateLimitImpact({
    basePolicies: baseRateLimitPolicies,
    candidatePolicies: candidateRateLimitPolicies,
    approvedIncreasePolicyIds,
  });
  for (const r of rlImpact.regressions) {
    /** @type {string} */
    let code = RegressionCode.QUOTA_WEAKENED;
    if (r.type === 'RATE_LIMIT_REMOVED' || r.type === 'RATE_LIMIT_DISABLED') {
      code = RegressionCode.RATE_LIMIT_REMOVED;
    } else if (r.type === 'RATE_LIMIT_SCOPE_CHANGED') {
      code = RegressionCode.RATE_LIMIT_SCOPE_CHANGED;
    } else if (r.type === 'RATE_LIMIT_COST_REDUCED') {
      code = RegressionCode.REQUEST_COST_REDUCED;
    } else if (r.type === 'RATE_LIMIT_FAILURE_MODE_WEAKENED') {
      code = RegressionCode.FAIL_MODE_WEAKENED;
    }
    findings.push({
      code,
      severity: r.severity,
      blocking: r.severity === 'CRITICAL',
      routeId: null,
      fixtureId: null,
      scope: r.scope,
      message: r.message,
      recommendation: `Review rate-limit change at ${r.scope}.`,
      baseline: null,
      candidate: null,
    });
  }

  // 4. Reuse resilience impact comparison
  const resImpact = compareResilienceImpact({
    basePools: baseResiliencePools,
    candidatePools: candidateResiliencePools,
    approvedPoolIds,
  });
  for (const r of resImpact.regressions) {
    /** @type {string} */
    let code = RegressionCode.REQUEST_DEADLINE_CHANGED;
    if (r.type === 'HEALTH_CHECK_DISABLED') code = RegressionCode.HEALTH_CHECK_DISABLED;
    else if (r.type === 'CIRCUIT_BREAKER_DISABLED') code = RegressionCode.CIRCUIT_BREAKER_DISABLED;
    else if (r.type === 'RETRY_ATTEMPTS_INCREASED') code = RegressionCode.RETRY_COUNT_INCREASED;
    else if (r.type === 'UNSAFE_NON_IDEMPOTENT_RETRY_ENABLED')
      code = RegressionCode.UNSAFE_RETRY_ENABLED;
    else if (r.type === 'UPSTREAM_INSTANCE_REMOVED')
      code = RegressionCode.UPSTREAM_INSTANCE_REMOVED;
    else if (r.type === 'TRAFFIC_WEIGHT_CHANGED') code = RegressionCode.TRAFFIC_WEIGHT_CHANGED;

    findings.push({
      code,
      severity: r.severity,
      blocking: r.type === 'UNSAFE_NON_IDEMPOTENT_RETRY_ENABLED' || r.severity === 'CRITICAL',
      routeId: null,
      fixtureId: null,
      scope: r.scope,
      message: r.message,
      recommendation: `Review resilience policy change at ${r.scope}.`,
      baseline: null,
      candidate: null,
    });
  }

  return deduplicateFindings(findings);
}
