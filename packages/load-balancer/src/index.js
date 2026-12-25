export {
  LoadBalanceStrategy,
  RoundRobinBalancer,
  SmoothWeightedRoundRobinBalancer,
} from './algorithms/balancers.js';
export {
  ActiveHealthChecker,
  InstanceHealthState,
  InstanceHealthTracker,
  isUpstreamFailureOutcome,
} from './health/health-monitor.js';
export {
  UpstreamPoolSelector,
  upstreamPoolInstanceSchema,
  upstreamPoolSchema,
} from './upstream/pool-selector.js';

/**
 * @typedef {import('./upstream/pool-selector.js').UpstreamPoolInstance} UpstreamPoolInstance
 * @typedef {import('./upstream/pool-selector.js').UpstreamPoolConfig} UpstreamPoolConfig
 */
