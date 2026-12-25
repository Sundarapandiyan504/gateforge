import { ConfigurationError, MatchType } from '@gateforge/contracts';
import { normalizeRoutePattern } from './path.js';

/**
 * Deterministic specificity rank used as tie-breaker when explicit route priorities are equal.
 */
export const MatchRank = Object.freeze({
  [MatchType.EXACT]: 4,
  [MatchType.PARAM]: 3,
  [MatchType.PREFIX]: 2,
  [MatchType.WILDCARD]: 1,
});

/**
 * @typedef {object} CompiledRoute
 * @property {string} id
 * @property {string} name
 * @property {string} host
 * @property {Set<string>} methods
 * @property {import('@gateforge/contracts').RouteMatchType} matchType
 * @property {number} matchRank
 * @property {string} normalizedPattern
 * @property {string[]} segments
 * @property {number} staticSegmentCount
 * @property {number} priority
 * @property {string} upstreamId
 * @property {import('@gateforge/contracts').PathRewrite | undefined} pathRewrite
 * @property {number | undefined} timeoutMs
 * @property {number | undefined} maxBodyBytes
 * @property {import('@gateforge/contracts').RoutePolicyRefs} policyRefs
 */

/**
 * @typedef {object} CompiledRouteIndex
 * @property {ReadonlyMap<string, readonly CompiledRoute[]>} exactByHostPath
 * @property {ReadonlyMap<string, readonly CompiledRoute[]>} nonExactByHost
 * @property {readonly CompiledRoute[]} allRoutes
 */

/**
 * @typedef {{ kind: 'matched', route: CompiledRoute, params: Record<string, string> }} MatchOk
 * @typedef {{ kind: 'method_not_allowed', allowedMethods: string[] }} MatchMethodNotAllowed
 * @typedef {{ kind: 'not_found' }} MatchNotFound
 * @typedef {MatchOk | MatchMethodNotAllowed | MatchNotFound} RouteMatchResult
 */

/**
 * Sort routes by deterministic precedence:
 * 1. Explicit priority (descending)
 * 2. Match type rank: exact(4) > param(3) > prefix(2) > wildcard(1)
 * 3. Static segment count (descending)
 * 4. Pattern length (descending)
 * @param {CompiledRoute} a
 * @param {CompiledRoute} b
 * @returns {number}
 */
function compareRoutePrecedence(a, b) {
  if (b.priority !== a.priority) {
    return b.priority - a.priority;
  }
  if (b.matchRank !== a.matchRank) {
    return b.matchRank - a.matchRank;
  }
  if (b.staticSegmentCount !== a.staticSegmentCount) {
    return b.staticSegmentCount - a.staticSegmentCount;
  }
  return b.normalizedPattern.length - a.normalizedPattern.length;
}

/**
 * Match a single compiled route against a canonical path and extract params if applicable.
 * @param {CompiledRoute} route
 * @param {string} canonicalPath
 * @returns {{ matched: true, params: Record<string, string> } | { matched: false }}
 */
function matchCompiledRoute(route, canonicalPath) {
  if (route.matchType === MatchType.EXACT) {
    return route.normalizedPattern === canonicalPath
      ? { matched: true, params: {} }
      : { matched: false };
  }

  if (route.matchType === MatchType.PREFIX) {
    const prefix = route.normalizedPattern;
    if (prefix === '/') {
      return { matched: true, params: {} };
    }
    if (canonicalPath === prefix || canonicalPath.startsWith(`${prefix}/`)) {
      return { matched: true, params: {} };
    }
    return { matched: false };
  }

  if (route.matchType === MatchType.WILDCARD) {
    const base = route.normalizedPattern.slice(0, -2); // strip `/*`
    if (base === '') {
      return { matched: true, params: { '*': canonicalPath.slice(1) } };
    }
    if (canonicalPath.startsWith(`${base}/`)) {
      return { matched: true, params: { '*': canonicalPath.slice(base.length + 1) } };
    }
    return { matched: false };
  }

  // Param route
  const pathSegments = canonicalPath.split('/');
  if (pathSegments.length !== route.segments.length) {
    return { matched: false };
  }

  /** @type {Record<string, string>} */
  const params = {};
  for (let i = 0; i < route.segments.length; i += 1) {
    const patternSeg = route.segments[i];
    const valueSeg = pathSegments[i];
    if (patternSeg.startsWith(':')) {
      const paramName = patternSeg.slice(1);
      if (!paramName || valueSeg.length === 0) {
        return { matched: false };
      }
      params[paramName] = valueSeg;
    } else if (patternSeg !== valueSeg) {
      return { matched: false };
    }
  }
  return { matched: true, params };
}

/**
 * Compile route definitions into immutable, pre-sorted lookup indexes.
 * Rejects invalid patterns, missing/disabled upstreams, duplicate route IDs,
 * and ambiguous route conflicts.
 * @param {readonly import('@gateforge/contracts').RouteConfig[]} routes
 * @param {ReadonlyMap<string, import('@gateforge/contracts').UpstreamConfig>} upstreamsById
 * @returns {CompiledRouteIndex}
 */
export function compileRouteIndex(routes, upstreamsById) {
  /** @type {Set<string>} */
  const seenIds = new Set();
  /** @type {Set<string>} */
  const conflictKeys = new Set();
  /** @type {Map<string, CompiledRoute[]>} */
  const exactByHostPath = new Map();
  /** @type {Map<string, CompiledRoute[]>} */
  const nonExactByHost = new Map();
  /** @type {CompiledRoute[]} */
  const allRoutes = [];

  for (const raw of routes) {
    if (seenIds.has(raw.id)) {
      throw new ConfigurationError(`Duplicate route id "${raw.id}".`);
    }
    seenIds.add(raw.id);

    if (!raw.enabled) {
      continue;
    }

    const upstream = upstreamsById.get(raw.upstreamId);
    if (!upstream) {
      throw new ConfigurationError(
        `Route "${raw.id}" references unknown upstream "${raw.upstreamId}".`,
      );
    }
    if (!upstream.enabled) {
      throw new ConfigurationError(
        `Route "${raw.id}" references disabled upstream "${raw.upstreamId}".`,
      );
    }

    const normalizedPattern = normalizeRoutePattern(raw.pathPattern, raw.matchType);
    if (normalizedPattern === null) {
      throw new ConfigurationError(
        `Route "${raw.id}" has invalid pathPattern "${raw.pathPattern}" for matchType "${raw.matchType}".`,
      );
    }

    const host = raw.host.trim().toLowerCase();
    const methods = new Set(raw.methods.map((m) => m.toUpperCase()));
    const segments = normalizedPattern.split('/');
    const staticSegmentCount = segments.filter(
      (s) => s.length > 0 && !s.startsWith(':') && s !== '*',
    ).length;

    const patternKeyBase = `${host}\0${raw.priority}\0${raw.matchType}\0${
      raw.matchType === MatchType.PARAM
        ? segments.map((s) => (s.startsWith(':') ? ':_' : s)).join('/')
        : normalizedPattern
    }`;

    for (const method of methods) {
      const conflictKey = `${patternKeyBase}\0${method}`;
      if (conflictKeys.has(conflictKey)) {
        throw new ConfigurationError(
          `Ambiguous route conflict detected for route "${raw.id}" (${method} ${host}${normalizedPattern}, priority=${raw.priority}).`,
        );
      }
      conflictKeys.add(conflictKey);
    }

    /** @type {CompiledRoute} */
    const compiled = Object.freeze({
      id: raw.id,
      name: raw.name,
      host,
      methods,
      matchType: raw.matchType,
      matchRank: MatchRank[raw.matchType],
      normalizedPattern,
      segments,
      staticSegmentCount,
      priority: raw.priority,
      upstreamId: raw.upstreamId,
      pathRewrite: raw.pathRewrite ? Object.freeze({ ...raw.pathRewrite }) : undefined,
      timeoutMs: raw.timeoutMs,
      maxBodyBytes: raw.maxBodyBytes,
      policyRefs: Object.freeze({ ...raw.policyRefs }),
    });

    allRoutes.push(compiled);

    if (compiled.matchType === MatchType.EXACT) {
      const key = `${host}\0${normalizedPattern}`;
      const bucket = exactByHostPath.get(key) ?? [];
      bucket.push(compiled);
      exactByHostPath.set(key, bucket);
    } else {
      const bucket = nonExactByHost.get(host) ?? [];
      bucket.push(compiled);
      nonExactByHost.set(host, bucket);
    }
  }

  /** @type {Map<string, readonly CompiledRoute[]>} */
  const frozenExactByHostPath = new Map();
  for (const [key, list] of exactByHostPath.entries()) {
    list.sort(compareRoutePrecedence);
    frozenExactByHostPath.set(key, Object.freeze(list));
  }
  /** @type {Map<string, readonly CompiledRoute[]>} */
  const frozenNonExactByHost = new Map();
  for (const [key, list] of nonExactByHost.entries()) {
    list.sort(compareRoutePrecedence);
    frozenNonExactByHost.set(key, Object.freeze(list));
  }
  allRoutes.sort(compareRoutePrecedence);

  return Object.freeze({
    exactByHostPath: frozenExactByHostPath,
    nonExactByHost: frozenNonExactByHost,
    allRoutes: Object.freeze(allRoutes),
  });
}

/**
 * Match a request against a compiled immutable route index using deterministic precedence.
 * Checks both host-exact and wildcard `*` host buckets so explicit priority always wins.
 * @param {CompiledRouteIndex} index
 * @param {{ host: string, method: string, canonicalPath: string }} input
 * @returns {RouteMatchResult}
 */
export function matchRoute(index, { host, method, canonicalPath }) {
  const normalizedHost = host.toLowerCase();
  const normalizedMethod = method.toUpperCase();

  /** @type {CompiledRoute[]} */
  const candidates = [];

  const exactHostMatches = index.exactByHostPath.get(`${normalizedHost}\0${canonicalPath}`);
  if (exactHostMatches) {
    candidates.push(...exactHostMatches);
  }
  if (normalizedHost !== '*') {
    const exactWildcardHost = index.exactByHostPath.get(`*\0${canonicalPath}`);
    if (exactWildcardHost) {
      candidates.push(...exactWildcardHost);
    }
  }

  const nonExactHost = index.nonExactByHost.get(normalizedHost);
  if (nonExactHost) {
    candidates.push(...nonExactHost);
  }
  if (normalizedHost !== '*') {
    const nonExactWildcardHost = index.nonExactByHost.get('*');
    if (nonExactWildcardHost) {
      candidates.push(...nonExactWildcardHost);
    }
  }

  if (candidates.length === 0) {
    return { kind: 'not_found' };
  }

  candidates.sort(compareRoutePrecedence);

  /** @type {Set<string>} */
  const allowedMethods = new Set();

  for (const route of candidates) {
    const match = matchCompiledRoute(route, canonicalPath);
    if (!match.matched) {
      continue;
    }
    if (route.methods.has(normalizedMethod)) {
      return { kind: 'matched', route, params: match.params };
    }
    for (const m of route.methods) {
      allowedMethods.add(m);
    }
  }

  if (allowedMethods.size > 0) {
    return { kind: 'method_not_allowed', allowedMethods: [...allowedMethods].sort() };
  }

  return { kind: 'not_found' };
}
