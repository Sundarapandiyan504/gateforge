import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ServiceStatus } from '@gateforge/contracts';
import {
  InstanceHealthState,
  InstanceHealthTracker,
  LoadBalanceStrategy,
  UpstreamPoolSelector,
} from '@gateforge/load-balancer';
import { createLogger } from '@gateforge/observability';
import { UpstreamPoolRegistry, validateUpstreamDestination } from '@gateforge/proxy';
import {
  RateLimitFailureMode,
  RateLimitScope,
  createRateLimiter,
  evaluateTokenBucket,
} from '@gateforge/rate-limiter';
import { CircuitBreaker, CircuitState } from '@gateforge/resilience';
import { SnapshotManager } from '@gateforge/routing';
import { createGatewayApp } from '../../apps/gateway/src/app.js';
import { loadGatewayConfig } from '../../apps/gateway/src/config.js';
import { createOrderService } from '../../examples/order-service/src/app.js';

/**
 * @param {ReturnType<typeof createOrderService>} app
 * @returns {Promise<string>}
 */
async function startOrder(app) {
  await app.listen({ host: '127.0.0.1', port: 0 });
  const addr = app.server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to resolve port');
  }
  return `http://127.0.0.1:${addr.port}`;
}

describe('Phase 6.1 — Actual createGatewayApp() runtime load-balancing & resilience integration', () => {
  /** @type {ReturnType<typeof createOrderService>} */
  let badSvc;
  /** @type {ReturnType<typeof createOrderService>} */
  let goodSvc;
  /** @type {import('../../apps/gateway/src/app.js').GatewayAppHandle} */
  let gateway;
  /** @type {InstanceHealthTracker} */
  let healthTracker;
  /** @type {Record<string, CircuitBreaker>} */
  let breakers;
  let gatewayUrl = '';
  let rateLimitChecks = 0;

  beforeAll(async () => {
    badSvc = createOrderService({ instanceId: 'bad-1' });
    badSvc.get('/flaky', async (_req, reply) => reply.code(503).send({ error: 'boom' }));
    badSvc.post('/flaky', async (_req, reply) => reply.code(503).send({ error: 'boom' }));

    goodSvc = createOrderService({ instanceId: 'good-2' });
    goodSvc.get('/flaky', async () => ({ instanceId: 'good-2', ok: true }));
    goodSvc.post('/flaky', async () => ({ instanceId: 'good-2', ok: true }));

    const [badOrigin, goodOrigin] = await Promise.all([startOrder(badSvc), startOrder(goodSvc)]);

    healthTracker = new InstanceHealthTracker({ failureThreshold: 1, recoveryThreshold: 1 });
    breakers = {
      'bad-1': new CircuitBreaker({
        instanceId: 'bad-1',
        failureThreshold: 1,
        openDurationMs: 60_000,
      }),
      'good-2': new CircuitBreaker({
        instanceId: 'good-2',
        failureThreshold: 3,
        openDurationMs: 60_000,
      }),
    };

    const selector = new UpstreamPoolSelector({
      pool: {
        id: 'orders',
        strategy: LoadBalanceStrategy.ROUND_ROBIN,
        instances: [
          { id: 'bad-1', origin: badOrigin, weight: 1, enabled: true },
          { id: 'good-2', origin: goodOrigin, weight: 1, enabled: true },
        ],
      },
      healthTracker,
      canExecuteBreaker: (id) => breakers[id]?.canExecute() ?? true,
    });

    const snapshotManager = new SnapshotManager({ validateUpstream: validateUpstreamDestination });
    snapshotManager.replace({
      version: '6.1.0-runtime',
      defaults: {
        requestTimeoutMs: 2000,
        connectTimeoutMs: 1000,
        maxBodyBytes: 1024 * 1024,
        allowedUpstreamOrigins: [badOrigin, goodOrigin],
        trustProxyHeaders: false,
      },
      upstreams: [{ id: 'orders', baseUrl: badOrigin, enabled: true, timeoutMs: 2000 }],
      routes: [
        {
          id: 'flaky-route',
          name: 'flaky route',
          enabled: true,
          methods: ['GET', 'POST'],
          host: '*',
          matchType: 'exact',
          pathPattern: '/flaky',
          priority: 100,
          upstreamId: 'orders',
          policyRefs: { rateLimit: 'single-charge' },
        },
      ],
    });

    /** @type {Map<string, import('@gateforge/rate-limiter').BucketState>} */
    const buckets = new Map();
    const rateLimiter = createRateLimiter({
      policies: {
        'single-charge': {
          policyId: 'single-charge',
          enabled: true,
          scope: RateLimitScope.ROUTE,
          capacity: 50,
          refillRate: 1,
          refillIntervalMs: 60_000,
          requestCost: 1,
          failureMode: RateLimitFailureMode.FAIL_CLOSED,
          operationTimeoutMs: 250,
        },
      },
      executor: {
        async consume({ key, policy }) {
          rateLimitChecks += 1;
          const { decision, nextState } = evaluateTokenBucket({
            policy,
            state: buckets.get(key) ?? null,
            nowMs: 1000,
          });
          buckets.set(key, nextState);
          return decision;
        },
      },
    });

    gateway = createGatewayApp({
      config: loadGatewayConfig({ GATEWAY_INSTANCE_ID: 'gw-61-runtime' }),
      logger: createLogger({
        service: 'gateway',
        instanceId: 'gw-61-runtime',
        level: 'silent',
        destination: new Writable({
          write(_c, _e, cb) {
            cb();
          },
        }),
      }),
      redis: {
        checkHealth: vi.fn(async () => ({ status: ServiceStatus.OK, latencyMs: 0.2 })),
        close: vi.fn(async () => undefined),
      },
      snapshotManager,
      upstreamRegistry: new UpstreamPoolRegistry(),
      rateLimiter,
      poolRuntime: {
        getSelector: (id) => (id === 'orders' ? selector : undefined),
        healthTracker,
        getBreaker: (id) => breakers[id],
        retryEnabled: true,
        maxAttempts: 2,
        initialBackoffMs: 5,
        maxBackoffMs: 10,
      },
    });

    await gateway.app.listen({ host: '127.0.0.1', port: 0 });
    const gwAddr = gateway.app.server.address();
    if (!gwAddr || typeof gwAddr === 'string') {
      throw new Error('Failed to resolve gateway port');
    }
    gatewayUrl = `http://127.0.0.1:${gwAddr.port}`;
  });

  afterAll(async () => {
    await Promise.all([gateway.shutdown(), badSvc.close(), goodSvc.close()]);
  });

  it('retries safe GET on alternate healthy instance while charging rate-limit quota ONLY ONCE', async () => {
    rateLimitChecks = 0;
    const res = await fetch(`${gatewayUrl}/flaky`, { method: 'GET' });
    expect(res.status).toBe(200);
    expect((await res.json()).instanceId).toBe('good-2');
    // Internal retry MUST NOT consume additional rate-limit tokens
    expect(rateLimitChecks).toBe(1);
    // bad-1 was marked unhealthy and its breaker opened
    expect(healthTracker.getState('bad-1')).toBe(InstanceHealthState.UNHEALTHY);
    expect(breakers['bad-1'].state).toBe(CircuitState.OPEN);
  });

  it('does NOT retry non-idempotent POST and returns 503 when all instances are unhealthy', async () => {
    healthTracker.setState('bad-1', InstanceHealthState.HEALTHY);
    breakers['bad-1'].transitionTo(CircuitState.CLOSED);

    // Non-idempotent POST hits bad-1 (returns 503) and is NOT retried
    const postRes = await fetch(`${gatewayUrl}/flaky`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ order: 1 }),
    });
    expect(postRes.status).toBe(503);

    // Mark both unhealthy -> controlled 503 without touching upstream
    healthTracker.setState('bad-1', InstanceHealthState.UNHEALTHY);
    healthTracker.setState('good-2', InstanceHealthState.UNHEALTHY);
    const noneRes = await fetch(`${gatewayUrl}/flaky`, { method: 'GET' });
    expect(noneRes.status).toBe(503);
  });
});
