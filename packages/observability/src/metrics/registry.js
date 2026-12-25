import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

/**
 * Convert an HTTP status code into a bounded status class label (2xx/3xx/4xx/5xx/other).
 * @param {number} statusCode
 * @returns {string}
 */
export function toStatusClass(statusCode) {
  if (statusCode >= 500) return '5xx';
  if (statusCode >= 400) return '4xx';
  if (statusCode >= 300) return '3xx';
  if (statusCode >= 200) return '2xx';
  return 'other';
}

/**
 * Create an isolated per-process Prometheus metrics registry for GateForge.
 * Avoids global mutable registries so tests and multiple app instances never collide.
 * All labels are strictly bounded — never include tenant IDs, user IDs, raw paths,
 * API keys, trace IDs, or request IDs.
 * @param {object} options
 * @param {string} options.service
 * @param {boolean} [options.collectDefaults]
 */
export function createMetricsRegistry({ service, collectDefaults = true }) {
  const registry = new Registry();
  registry.setDefaultLabels({ service });

  if (collectDefaults) {
    collectDefaultMetrics({ register: registry, prefix: 'gateforge_nodejs_' });
  }

  const httpRequestsTotal = new Counter({
    name: 'gateforge_http_requests_total',
    help: 'Total HTTP requests processed by GateForge',
    labelNames: ['method', 'status_class'],
    registers: [registry],
  });

  const httpRequestDurationSeconds = new Histogram({
    name: 'gateforge_http_request_duration_seconds',
    help: 'HTTP request duration in seconds',
    labelNames: ['method', 'status_class'],
    buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [registry],
  });

  const httpRequestsInFlight = new Gauge({
    name: 'gateforge_http_requests_in_flight',
    help: 'Currently active in-flight HTTP requests',
    registers: [registry],
  });

  const upstreamRequestsTotal = new Counter({
    name: 'gateforge_upstream_requests_total',
    help: 'Total upstream proxy attempts',
    labelNames: ['outcome'],
    registers: [registry],
  });

  const upstreamRequestDurationSeconds = new Histogram({
    name: 'gateforge_upstream_request_duration_seconds',
    help: 'Upstream request duration in seconds',
    labelNames: ['outcome'],
    buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [registry],
  });

  const upstreamFailuresTotal = new Counter({
    name: 'gateforge_upstream_failures_total',
    help: 'Total upstream failures by bounded category',
    labelNames: ['category'],
    registers: [registry],
  });

  const authAttemptsTotal = new Counter({
    name: 'gateforge_auth_attempts_total',
    help: 'Total authentication attempts by type and outcome',
    labelNames: ['type', 'outcome'],
    registers: [registry],
  });

  const authzDecisionsTotal = new Counter({
    name: 'gateforge_authz_decisions_total',
    help: 'Total authorization decisions by outcome and reason',
    labelNames: ['outcome', 'reason'],
    registers: [registry],
  });

  const credentialCacheEventsTotal = new Counter({
    name: 'gateforge_credential_cache_events_total',
    help: 'Credential cache events (hit/miss/invalidated)',
    labelNames: ['event'],
    registers: [registry],
  });

  const rateLimitDecisionsTotal = new Counter({
    name: 'gateforge_rate_limit_decisions_total',
    help: 'Rate-limit decisions (allowed/rejected/unavailable/fail_open)',
    labelNames: ['decision'],
    registers: [registry],
  });

  const rateLimitRedisDurationSeconds = new Histogram({
    name: 'gateforge_rate_limit_redis_duration_seconds',
    help: 'Redis Lua token bucket execution duration in seconds',
    buckets: [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 1],
    registers: [registry],
  });

  const rateLimitDegradedTotal = new Counter({
    name: 'gateforge_rate_limit_degraded_total',
    help: 'Explicit fail-open rate-limit degradations',
    registers: [registry],
  });

  const rateLimitScriptReloadsTotal = new Counter({
    name: 'gateforge_rate_limit_script_reloads_total',
    help: 'Redis Lua NOSCRIPT reloads',
    registers: [registry],
  });

  const circuitBreakerTransitionsTotal = new Counter({
    name: 'gateforge_circuit_breaker_transitions_total',
    help: 'Circuit-breaker state transitions',
    labelNames: ['to_state'],
    registers: [registry],
  });

  const retryAttemptsTotal = new Counter({
    name: 'gateforge_retry_attempts_total',
    help: 'Internal upstream retry attempts',
    labelNames: ['outcome'],
    registers: [registry],
  });

  const previewRunsTotal = new Counter({
    name: 'gateforge_preview_runs_total',
    help: 'Policy Impact Preview runs by verdict',
    labelNames: ['verdict'],
    registers: [registry],
  });

  const previewDurationSeconds = new Histogram({
    name: 'gateforge_preview_duration_seconds',
    help: 'Policy Impact Preview execution duration in seconds',
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });

  const previewFixturesEvaluatedTotal = new Counter({
    name: 'gateforge_preview_fixtures_evaluated_total',
    help: 'Total synthetic fixtures evaluated offline',
    registers: [registry],
  });

  const previewFindingsTotal = new Counter({
    name: 'gateforge_preview_findings_total',
    help: 'Policy preview findings by severity',
    labelNames: ['severity'],
    registers: [registry],
  });

  const previewApprovalDecisionsTotal = new Counter({
    name: 'gateforge_preview_approval_decisions_total',
    help: 'Preview approval/rejection decisions',
    labelNames: ['decision'],
    registers: [registry],
  });

  const activationCommitsTotal = new Counter({
    name: 'gateforge_activation_commits_total',
    help: 'Committed configuration activations by operation type',
    labelNames: ['operation_type'],
    registers: [registry],
  });

  const activationConvergenceDurationSeconds = new Histogram({
    name: 'gateforge_activation_convergence_duration_seconds',
    help: 'Time until all registered replicas converge on a new epoch',
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
    registers: [registry],
  });

  const configurationSyncTotal = new Counter({
    name: 'gateforge_configuration_sync_total',
    help: 'Gateway configuration sync attempts by action',
    labelNames: ['action'],
    registers: [registry],
  });

  const configurationStaleAgeSeconds = new Gauge({
    name: 'gateforge_configuration_stale_age_seconds',
    help: 'Seconds since last authoritative configuration reconciliation',
    registers: [registry],
  });

  const outboxPending = new Gauge({
    name: 'gateforge_outbox_pending',
    help: 'Current number of pending transactional outbox events',
    registers: [registry],
  });

  const outboxPublishTotal = new Counter({
    name: 'gateforge_outbox_publish_total',
    help: 'Outbox publication attempts by outcome',
    labelNames: ['outcome'],
    registers: [registry],
  });

  return {
    registry,
    httpRequestsTotal,
    httpRequestDurationSeconds,
    httpRequestsInFlight,
    upstreamRequestsTotal,
    upstreamRequestDurationSeconds,
    upstreamFailuresTotal,
    authAttemptsTotal,
    authzDecisionsTotal,
    credentialCacheEventsTotal,
    rateLimitDecisionsTotal,
    rateLimitRedisDurationSeconds,
    rateLimitDegradedTotal,
    rateLimitScriptReloadsTotal,
    circuitBreakerTransitionsTotal,
    retryAttemptsTotal,
    previewRunsTotal,
    previewDurationSeconds,
    previewFixturesEvaluatedTotal,
    previewFindingsTotal,
    previewApprovalDecisionsTotal,
    activationCommitsTotal,
    activationConvergenceDurationSeconds,
    configurationSyncTotal,
    configurationStaleAgeSeconds,
    outboxPending,
    outboxPublishTotal,
  };
}

/**
 * Minimal Fastify-compatible surface so @gateforge/observability stays decoupled from fastify.
 * @typedef {object} MetricsReplyLike
 * @property {number} statusCode
 * @property {(name: string, value: string) => MetricsReplyLike} header
 * @property {(statusCode: number) => MetricsReplyLike} code
 * @property {(payload: string) => unknown} send
 */

/**
 * @typedef {object} MetricsAppLike
 * @property {(name: 'onRequest' | 'onResponse', fn: (req: { method: string, url: string }, reply: MetricsReplyLike) => Promise<void>) => unknown} addHook
 * @property {(path: string, handler: (req: unknown, reply: MetricsReplyLike) => Promise<unknown>) => unknown} get
 */

/**
 * Attach Prometheus HTTP tracking hooks and `GET /metrics` exposition endpoint to Fastify.
 * @param {MetricsAppLike} app
 * @param {ReturnType<typeof createMetricsRegistry>} metrics
 */
export function registerMetricsEndpoint(app, metrics) {
  /** @type {WeakMap<object, bigint>} */
  const startTimes = new WeakMap();

  app.addHook('onRequest', async (request) => {
    if (request.url === '/metrics') {
      return;
    }
    startTimes.set(request, process.hrtime.bigint());
    metrics.httpRequestsInFlight.inc();
  });

  app.addHook('onResponse', async (request, reply) => {
    const start = startTimes.get(request);
    if (start === undefined) {
      return;
    }
    metrics.httpRequestsInFlight.dec();
    const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
    const labels = {
      method: request.method.toUpperCase(),
      status_class: toStatusClass(reply.statusCode),
    };
    metrics.httpRequestsTotal.inc(labels);
    metrics.httpRequestDurationSeconds.observe(labels, durationSec);
  });

  app.get('/metrics', async (_request, reply) => {
    const payload = await metrics.registry.metrics();
    return reply.header('content-type', metrics.registry.contentType).code(200).send(payload);
  });
}
