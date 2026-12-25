export {
  applyPathRewrite,
  canonicalizeRequestTarget,
  normalizeHost,
  normalizeRoutePattern,
} from './path.js';
export { MatchRank, compileRouteIndex, matchRoute } from './compiler.js';
export { SnapshotManager, buildCompiledSnapshot } from './snapshot.js';

/**
 * @typedef {import('./path.js').CanonicalTargetResult} CanonicalTargetResult
 * @typedef {import('./compiler.js').CompiledRoute} CompiledRoute
 * @typedef {import('./compiler.js').CompiledRouteIndex} CompiledRouteIndex
 * @typedef {import('./compiler.js').RouteMatchResult} RouteMatchResult
 * @typedef {import('./snapshot.js').CompiledGatewaySnapshot} CompiledGatewaySnapshot
 */
