import { Writable } from 'node:stream';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuthMode, createJwtVerifier } from '@gateforge/authentication';
import { ServiceStatus } from '@gateforge/contracts';
import { createOrderService } from '../../examples/order-service/src/app.js';
import { createGatewayApp } from '../../apps/gateway/src/app.js';
import { loadGatewayConfig } from '../../apps/gateway/src/config.js';
import { createLogger } from '@gateforge/observability';
import { UpstreamPoolRegistry, validateUpstreamDestination } from '@gateforge/proxy';
import {
  RateLimitFailureMode,
  RateLimitScope,
  createRateLimiter,
  evaluateTokenBucket,
} from '@gateforge/rate-limiter';
import { SnapshotManager } from '@gateforge/routing';

function createSilentLogger() {
  return createLogger({
    service: 'gateway',
    instanceId: 'gw-rl-test',
    level: 'silent',
    destination: new Writable({
      write(_c, _e, cb) {
        cb();
      },
    }),
  });
}

/**
 * Shared atomic in-memory token bucket backend used for localhost multi-replica HTTP tests
 * when Docker/Redis is unavailable. Real Redis atomicity lives in tests/integration/rate-limiter.integration.test.js.
 */
function createSharedBucketStore() {
  /** @type {Map<string, import('@gateforge/rate-limiter').BucketState>} */
  const buckets = new Map();
  let unavailable = false;
  let nowMs = 1_000_000;

  return {
    setUnavailable: (/** @type {boolean} */ flag) => {
      unavailable = flag;
    },
    advanceMs: (/** @type {number} */ delta) => {
      nowMs += delta;
    },
    executor: {
      /**
       * @param {{ key: string, policy: import('@gateforge/rate-limiter').RateLimitPolicy }} params
       */
      async consume({ key, policy }) {
        if (unavailable) {
          throw new Error('Redis down');
        }
        const prev = buckets.get(key) ?? null;
        const { decision, nextState } = evaluateTokenBucket({ policy, state: prev, nowMs });
        buckets.set(key, nextState);
        return decision;
      },
    },
  };
}

describe('Gateway distributed rate-limiting & Phase 3 fail-closed closure (HTTP)', () => {
  /** @type {ReturnType<typeof createOrderService>} */
  let orderSvc;
  /** @type {import('../../apps/gateway/src/app.js').GatewayAppHandle} */
  let gw1;
  /** @type {import('../../apps/gateway/src/app.js').GatewayAppHandle} */
  let gw2;
  /** @type {import('jose').CryptoKey} */
  let privateKey;
  let gw1Url = '';
  let gw2Url = '';
  let upstreamHits = 0;
  const sharedStore = createSharedBucketStore();

  beforeAll(async () => {
    orderSvc = createOrderService({ instanceId: 'order-rl-e2e' });
    orderSvc.addHook('onRequest', async (req) => {
      if (!req.url.startsWith('/health')) {
        upstreamHits += 1;
      }
    });
    await orderSvc.listen({ host: '127.0.0.1', port: 0 });
    const addr = orderSvc.server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to resolve order-service port');
    }

    const kp = await generateKeyPair('RS256');
    privateKey = kp.privateKey;
    const pubJwk = await exportJWK(kp.publicKey);
    pubJwk.kid = 'rl-kid-1';
    pubJwk.alg = 'RS256';
    pubJwk.use = 'sig';

    const jwtVerifier = createJwtVerifier({
      config: {
        issuer: 'https://issuer.local',
        audience: 'gateforge-rl',
        allowedAlgorithms: ['RS256'],
      },
      localKeySet: createLocalJWKSet({ keys: [pubJwk] }),
    });

    const snapshotManager = new SnapshotManager({ validateUpstream: validateUpstreamDestination });
    snapshotManager.replace({
      version: '4.0.0-rl',
      defaults: {
        requestTimeoutMs: 2000,
        connectTimeoutMs: 1000,
        maxBodyBytes: 1024 * 1024,
        allowedUpstreamOrigins: [`http://127.0.0.1:${addr.port}`],
        trustProxyHeaders: false,
      },
      upstreams: [{ id: 'orders', baseUrl: `http://127.0.0.1:${addr.port}`, enabled: true }],
      routes: [
        {
          id: 'orders-protected',
          name: 'protected orders with strict quota',
          enabled: true,
          methods: ['GET'],
          host: '*',
          matchType: 'exact',
          pathPattern: '/orders',
          priority: 100,
          upstreamId: 'orders',
          policyRefs: { auth: 'jwt-auth', rateLimit: 'strict-quota' },
        },
        {
          id: 'orders-missing-auth',
          name: 'route missing auth policy fails closed',
          enabled: true,
          methods: ['GET'],
          host: '*',
          matchType: 'exact',
          pathPattern: '/orders/42',
          priority: 100,
          upstreamId: 'orders',
          policyRefs: { rateLimit: 'strict-quota' },
        },
        {
          id: 'public-fail-open',
          name: 'low-risk route with explicit fail-open',
          enabled: true,
          methods: ['GET'],
          host: '*',
          matchType: 'exact',
          pathPattern: '/echo',
          priority: 100,
          upstreamId: 'orders',
          policyRefs: { auth: 'public', rateLimit: 'open-quota' },
        },
      ],
    });

    /** @type {Record<string, import('@gateforge/authentication').RouteAuthPolicy>} */
    const policies = {
      public: {
        mode: AuthMode.PUBLIC,
        requiredRoles: [],
        requiredScopes: [],
        allowedTenants: [],
        forwardedHeaders: [],
      },
      'jwt-auth': {
        mode: AuthMode.JWT,
        requiredRoles: ['support'],
        requiredScopes: ['orders:read'],
        allowedTenants: [],
        forwardedHeaders: ['x-gateforge-tenant-id'],
      },
    };

    const rlPolicies = {
      'strict-quota': {
        policyId: 'strict-quota',
        enabled: true,
        scope: RateLimitScope.TENANT,
        capacity: 100,
        refillRate: 1,
        refillIntervalMs: 60_000,
        requestCost: 1,
        failureMode: RateLimitFailureMode.FAIL_CLOSED,
        operationTimeoutMs: 250,
      },
      'open-quota': {
        policyId: 'open-quota',
        enabled: true,
        scope: RateLimitScope.ROUTE,
        capacity: 100,
        refillRate: 1,
        refillIntervalMs: 60_000,
        requestCost: 1,
        failureMode: RateLimitFailureMode.FAIL_OPEN,
        operationTimeoutMs: 250,
      },
    };

    const makeGw = (/** @type {string} */ id) =>
      createGatewayApp({
        config: loadGatewayConfig({ GATEWAY_INSTANCE_ID: id }),
        logger: createSilentLogger(),
        redis: {
          checkHealth: vi.fn(async () => ({ status: ServiceStatus.OK, latencyMs: 0.2 })),
          close: vi.fn(async () => undefined),
        },
        snapshotManager,
        upstreamRegistry: new UpstreamPoolRegistry(),
        auth: { policies, jwtVerifier },
        rateLimiter: createRateLimiter({ policies: rlPolicies, executor: sharedStore.executor }),
      });

    gw1 = makeGw('gw-rl-1');
    gw2 = makeGw('gw-rl-2');
    await Promise.all([
      gw1.app.listen({ host: '127.0.0.1', port: 0 }),
      gw2.app.listen({ host: '127.0.0.1', port: 0 }),
    ]);

    const a1 = gw1.app.server.address();
    const a2 = gw2.app.server.address();
    if (!a1 || typeof a1 === 'string' || !a2 || typeof a2 === 'string') {
      throw new Error('Failed to get gateway ports');
    }
    gw1Url = `http://127.0.0.1:${a1.port}`;
    gw2Url = `http://127.0.0.1:${a2.port}`;
  });

  afterAll(async () => {
    await Promise.all([gw1.shutdown(), gw2.shutdown(), orderSvc.close()]);
  });

  it('fails closed on missing route auth policy and enforces auth before rate limiting', async () => {
    upstreamHits = 0;
    const missingAuth = await fetch(`${gw1Url}/orders/42`);
    expect(missingAuth.status).toBe(403);
    expect(upstreamHits).toBe(0);

    const noCreds = await fetch(`${gw1Url}/orders`);
    expect(noCreds.status).toBe(401);
    expect(upstreamHits).toBe(0);
  });

  it('enforces shared quota across two gateway instances (100 capacity, 300 concurrent requests)', async () => {
    upstreamHits = 0;
    const nowSec = Math.floor(Date.now() / 1000);
    const makeToken = (/** @type {string} */ tenantId) =>
      new SignJWT({
        sub: 'u-1',
        tenant_id: tenantId,
        roles: ['support'],
        scopes: ['orders:read'],
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'rl-kid-1' })
        .setIssuer('https://issuer.local')
        .setAudience('gateforge-rl')
        .setExpirationTime(nowSec + 300)
        .sign(privateKey);

    const tokenA = await makeToken('tenant-a');
    const tokenB = await makeToken('tenant-b');

    const total = 300;
    const results = await Promise.all(
      Array.from({ length: total }, (_, idx) => {
        const target = idx % 2 === 0 ? gw1Url : gw2Url;
        return fetch(`${target}/orders`, {
          headers: { authorization: `Bearer ${tokenA}` },
        });
      }),
    );

    const okCount = results.filter((r) => r.status === 200).length;
    const limitedCount = results.filter((r) => r.status === 429).length;
    const sample429 = results.find((r) => r.status === 429);

    expect(okCount).toBe(100);
    expect(limitedCount).toBe(200);
    expect(sample429?.headers.get('retry-after')).toBeTruthy();
    expect(upstreamHits).toBe(100);

    // Different tenant receives isolated quota
    const tenantBRes = await fetch(`${gw2Url}/orders`, {
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(tenantBRes.status).toBe(200);
  });

  it('returns 503 RATE_LIMITER_UNAVAILABLE under FAIL_CLOSED and allows degraded FAIL_OPEN', async () => {
    sharedStore.setUnavailable(true);
    try {
      const nowSec = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({
        sub: 'u-2',
        tenant_id: 'tenant-outage',
        roles: ['support'],
        scopes: ['orders:read'],
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'rl-kid-1' })
        .setIssuer('https://issuer.local')
        .setAudience('gateforge-rl')
        .setExpirationTime(nowSec + 300)
        .sign(privateKey);

      const closedRes = await fetch(`${gw1Url}/orders`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(closedRes.status).toBe(503);
      expect((await closedRes.json()).error.code).toBe('RATE_LIMITER_UNAVAILABLE');

      const openRes = await fetch(`${gw1Url}/echo`);
      expect(openRes.status).toBe(200);
      expect(openRes.headers.get('x-gateforge-ratelimit-status')).toBe('degraded-fail-open');
    } finally {
      sharedStore.setUnavailable(false);
    }
  });
});
