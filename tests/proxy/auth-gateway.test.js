import { Writable } from 'node:stream';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AuthMode,
  createApiKeyService,
  createInMemoryApiKeyStore,
  createJwtVerifier,
} from '@gateforge/authentication';
import { ServiceStatus } from '@gateforge/contracts';
import { createOrderService } from '../../examples/order-service/src/app.js';
import { createGatewayApp } from '../../apps/gateway/src/app.js';
import { loadGatewayConfig } from '../../apps/gateway/src/config.js';
import { createLogger } from '@gateforge/observability';
import { UpstreamPoolRegistry, validateUpstreamDestination } from '@gateforge/proxy';
import { SnapshotManager } from '@gateforge/routing';

describe('Gateway live auth & authorization integration', () => {
  /** @type {ReturnType<typeof createOrderService>} */
  let orderSvc;
  /** @type {import('../../apps/gateway/src/app.js').GatewayAppHandle} */
  let gateway;
  /** @type {import('jose').CryptoKey} */
  let privateKey;
  /** @type {ReturnType<typeof createApiKeyService>} */
  let apiKeyService;
  let gatewayUrl = '';
  let upstreamHits = 0;

  beforeAll(async () => {
    orderSvc = createOrderService({ instanceId: 'order-auth-e2e' });
    orderSvc.addHook('onRequest', async (req) => {
      if (!req.url.startsWith('/health')) {
        upstreamHits += 1;
      }
    });
    await orderSvc.listen({ host: '127.0.0.1', port: 0 });
    const addr = orderSvc.server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to get upstream port');
    }

    const kp = await generateKeyPair('RS256');
    privateKey = kp.privateKey;
    const pubJwk = await exportJWK(kp.publicKey);
    pubJwk.kid = 'gw-kid-1';
    pubJwk.alg = 'RS256';
    pubJwk.use = 'sig';

    const jwtVerifier = createJwtVerifier({
      config: {
        issuer: 'https://issuer.local',
        audience: 'gateforge-gw',
        allowedAlgorithms: ['RS256'],
      },
      localKeySet: createLocalJWKSet({ keys: [pubJwk] }),
    });

    apiKeyService = createApiKeyService({
      hmacSecret: 'gateway-e2e-api-key-secret-32-bytes',
      store: createInMemoryApiKeyStore(),
    });

    const snapshotManager = new SnapshotManager({ validateUpstream: validateUpstreamDestination });
    snapshotManager.replace({
      version: '3.0.0-auth',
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
          id: 'public-echo',
          name: 'public echo',
          enabled: true,
          methods: ['GET'],
          host: '*',
          matchType: 'exact',
          pathPattern: '/echo',
          priority: 100,
          upstreamId: 'orders',
          policyRefs: { auth: 'public' },
        },
        {
          id: 'protected-orders',
          name: 'protected orders',
          enabled: true,
          methods: ['GET'],
          host: '*',
          matchType: 'param',
          pathPattern: '/orders/:id',
          priority: 100,
          upstreamId: 'orders',
          policyRefs: { auth: 'orders-jwt' },
        },
        {
          id: 'api-key-orders',
          name: 'api key orders',
          enabled: true,
          methods: ['GET'],
          host: '*',
          matchType: 'exact',
          pathPattern: '/orders',
          priority: 100,
          upstreamId: 'orders',
          policyRefs: { auth: 'orders-api-key' },
        },
      ],
    });

    /** @type {Record<string, import('@gateforge/authentication').RouteAuthPolicy>} */
    const authPolicies = {
      public: {
        mode: AuthMode.PUBLIC,
        requiredRoles: [],
        requiredScopes: [],
        allowedTenants: [],
        forwardedHeaders: [],
      },
      'orders-jwt': {
        mode: AuthMode.JWT,
        requiredRoles: ['admin', 'support'],
        requiredScopes: ['orders:read'],
        allowedTenants: ['tenant-demo'],
        forwardedHeaders: [
          'x-gateforge-tenant-id',
          'x-gateforge-principal',
          'x-gateforge-auth-type',
        ],
      },
      'orders-api-key': {
        mode: AuthMode.API_KEY,
        requiredRoles: [],
        requiredScopes: ['orders:list'],
        allowedTenants: ['tenant-demo'],
        forwardedHeaders: ['x-gateforge-tenant-id', 'x-gateforge-auth-type'],
      },
    };

    gateway = createGatewayApp({
      config: loadGatewayConfig({ GATEWAY_INSTANCE_ID: 'gw-auth-e2e' }),
      logger: createLogger({
        service: 'gateway',
        instanceId: 'gw-auth-e2e',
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
      auth: { policies: authPolicies, jwtVerifier, apiKeyService },
    });

    await gateway.app.listen({ host: '127.0.0.1', port: 0 });
    const gwAddr = gateway.app.server.address();
    if (!gwAddr || typeof gwAddr === 'string') {
      throw new Error('Failed to get gateway port');
    }
    gatewayUrl = `http://127.0.0.1:${gwAddr.port}`;
  });

  afterAll(async () => {
    await gateway.shutdown();
    await orderSvc.close();
  });

  it('never forwards denied 401/403 requests to upstream and sanitizes spoofed identity headers', async () => {
    upstreamHits = 0;

    // Missing credentials -> 401, zero upstream calls
    const missing = await fetch(`${gatewayUrl}/orders/42`, {
      headers: {
        'x-gateforge-tenant-id': 'spoofed',
        'x-gateforge-roles': 'admin',
      },
    });
    expect(missing.status).toBe(401);
    expect(upstreamHits).toBe(0);

    // Valid JWT with viewer role -> 403, zero upstream calls
    const nowSec = Math.floor(Date.now() / 1000);
    const viewerJwt = await new SignJWT({
      sub: 'viewer-1',
      tenant_id: 'tenant-demo',
      roles: ['viewer'],
      scopes: ['orders:read'],
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'gw-kid-1' })
      .setIssuer('https://issuer.local')
      .setAudience('gateforge-gw')
      .setExpirationTime(nowSec + 300)
      .sign(privateKey);

    const forbidden = await fetch(`${gatewayUrl}/orders/42`, {
      headers: { authorization: `Bearer ${viewerJwt}` },
    });
    expect(forbidden.status).toBe(403);
    expect(upstreamHits).toBe(0);

    // Valid JWT with support role -> 200, upstream hit once
    const supportJwt = await new SignJWT({
      sub: 'support-1',
      tenant_id: 'tenant-demo',
      roles: ['support'],
      scopes: ['orders:read'],
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'gw-kid-1' })
      .setIssuer('https://issuer.local')
      .setAudience('gateforge-gw')
      .setExpirationTime(nowSec + 300)
      .sign(privateKey);

    const ok = await fetch(`${gatewayUrl}/orders/42`, {
      headers: { authorization: `Bearer ${supportJwt}` },
    });
    expect(ok.status).toBe(200);
    expect(upstreamHits).toBe(1);

    // Public route strips spoofed identity headers
    const echo = await fetch(`${gatewayUrl}/echo`, {
      headers: { 'x-gateforge-tenant-id': 'evil', 'x-gateforge-roles': 'admin' },
    });
    expect(echo.status).toBe(200);
    const echoBody = await echo.json();
    expect(echoBody.headers['x-gateforge-tenant-id']).toBeUndefined();
    expect(echoBody.headers['x-gateforge-roles']).toBeUndefined();
  });

  it('enforces API key authentication and revocation on gateway routes', async () => {
    const key = await apiKeyService.createKey({
      tenantId: 'tenant-demo',
      principalId: 'svc-reader',
      scopes: ['orders:list'],
    });

    const ok = await fetch(`${gatewayUrl}/orders`, {
      headers: { 'x-api-key': key.rawKey },
    });
    expect(ok.status).toBe(200);

    await apiKeyService.revokeKey(key.metadata.keyId, 'admin');
    const revoked = await fetch(`${gatewayUrl}/orders`, {
      headers: { 'x-api-key': key.rawKey },
    });
    expect(revoked.status).toBe(401);
  });
});
