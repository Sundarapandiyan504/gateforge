import http from 'node:http';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ServiceStatus } from '@gateforge/contracts';
import { createOrderService } from '../../examples/order-service/src/app.js';
import { createPaymentMockService } from '../../examples/payment-mock-service/src/app.js';
import { createUserService } from '../../examples/user-service/src/app.js';
import { createGatewayApp } from '../../apps/gateway/src/app.js';
import { loadGatewayConfig } from '../../apps/gateway/src/config.js';
import { createLogger } from '@gateforge/observability';
import { UpstreamPoolRegistry, validateUpstreamDestination } from '@gateforge/proxy';
import { SnapshotManager } from '@gateforge/routing';

function createSilentLogger() {
  return createLogger({
    service: 'gateway',
    instanceId: 'gw-proxy-test',
    level: 'silent',
    destination: new Writable({
      write(_c, _e, cb) {
        cb();
      },
    }),
  });
}

/**
 * @param {{ listen: (opts: { host: string, port: number }) => Promise<string>, server: import('node:http').Server }} app
 * @returns {Promise<number>}
 */
async function listenEphemeral(app) {
  await app.listen({ host: '127.0.0.1', port: 0 });
  const addr = app.server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to get listening port');
  }
  return addr.port;
}

describe('Reverse proxy HTTP integration (local mock services)', () => {
  /** @type {ReturnType<typeof createUserService>} */
  let userSvc;
  /** @type {ReturnType<typeof createOrderService>} */
  let orderSvc;
  /** @type {ReturnType<typeof createPaymentMockService>} */
  let paymentSvc;
  /** @type {import('../../apps/gateway/src/app.js').GatewayAppHandle} */
  let gateway;
  /** @type {SnapshotManager} */
  let snapshotManager;
  /** @type {UpstreamPoolRegistry} */
  let upstreamRegistry;
  let gatewayUrl = '';
  let orderPort = 0;
  let userPort = 0;
  let paymentPort = 0;

  /**
   * @param {number} deadPort
   */
  function buildSnapshotConfig(deadPort = 1) {
    return {
      version: '2.0.0-test',
      defaults: {
        requestTimeoutMs: 1500,
        connectTimeoutMs: 500,
        maxBodyBytes: 1024,
        allowedUpstreamOrigins: [
          `http://127.0.0.1:${userPort}`,
          `http://127.0.0.1:${orderPort}`,
          `http://127.0.0.1:${paymentPort}`,
          `http://127.0.0.1:${deadPort}`,
        ],
        trustProxyHeaders: false,
      },
      upstreams: [
        { id: 'users', baseUrl: `http://127.0.0.1:${userPort}`, enabled: true, timeoutMs: 1500 },
        { id: 'orders', baseUrl: `http://127.0.0.1:${orderPort}`, enabled: true, timeoutMs: 1500 },
        {
          id: 'payments',
          baseUrl: `http://127.0.0.1:${paymentPort}`,
          enabled: true,
          timeoutMs: 1500,
        },
        { id: 'dead', baseUrl: `http://127.0.0.1:${deadPort}`, enabled: true, timeoutMs: 500 },
      ],
      routes: [
        {
          id: 'users-list',
          name: 'users list',
          enabled: true,
          methods: ['GET'],
          host: '*',
          matchType: 'exact',
          pathPattern: '/users',
          priority: 100,
          upstreamId: 'users',
        },
        {
          id: 'orders-col',
          name: 'orders collection',
          enabled: true,
          methods: ['GET', 'POST'],
          host: '*',
          matchType: 'exact',
          pathPattern: '/orders',
          priority: 100,
          upstreamId: 'orders',
        },
        {
          id: 'orders-item',
          name: 'orders item',
          enabled: true,
          methods: ['GET', 'PUT', 'PATCH', 'DELETE', 'HEAD'],
          host: '*',
          matchType: 'param',
          pathPattern: '/orders/:id',
          priority: 100,
          upstreamId: 'orders',
        },
        {
          id: 'echo',
          name: 'echo headers and query',
          enabled: true,
          methods: ['GET'],
          host: '*',
          matchType: 'exact',
          pathPattern: '/echo',
          priority: 100,
          upstreamId: 'orders',
        },
        {
          id: 'stream-large',
          name: 'stream large',
          enabled: true,
          methods: ['GET'],
          host: '*',
          matchType: 'exact',
          pathPattern: '/stream/large',
          priority: 100,
          upstreamId: 'orders',
        },
        {
          id: 'delay-short-timeout',
          name: 'delay timeout test',
          enabled: true,
          methods: ['GET'],
          host: '*',
          matchType: 'exact',
          pathPattern: '/simulate/delay',
          priority: 100,
          upstreamId: 'orders',
          timeoutMs: 120,
        },
        {
          id: 'sim-error',
          name: 'simulate error',
          enabled: true,
          methods: ['GET'],
          host: '*',
          matchType: 'exact',
          pathPattern: '/simulate/error',
          priority: 100,
          upstreamId: 'orders',
        },
        {
          id: 'payments-sim',
          name: 'payments mock',
          enabled: true,
          methods: ['POST'],
          host: '*',
          matchType: 'exact',
          pathPattern: '/payments/simulate',
          priority: 100,
          upstreamId: 'payments',
        },
        {
          id: 'dead-route',
          name: 'dead upstream',
          enabled: true,
          methods: ['GET'],
          host: '*',
          matchType: 'exact',
          pathPattern: '/dead',
          priority: 100,
          upstreamId: 'dead',
        },
      ],
    };
  }

  beforeAll(async () => {
    userSvc = createUserService({ instanceId: 'user-e2e' });
    orderSvc = createOrderService({ instanceId: 'order-e2e' });
    paymentSvc = createPaymentMockService({ instanceId: 'pay-e2e' });

    [userPort, orderPort, paymentPort] = await Promise.all([
      listenEphemeral(userSvc),
      listenEphemeral(orderSvc),
      listenEphemeral(paymentSvc),
    ]);

    snapshotManager = new SnapshotManager({ validateUpstream: validateUpstreamDestination });
    snapshotManager.replace(buildSnapshotConfig(1));
    upstreamRegistry = new UpstreamPoolRegistry();

    const redis = {
      checkHealth: vi.fn(async () => ({ status: ServiceStatus.OK, latencyMs: 0.5 })),
      close: vi.fn(async () => undefined),
    };
    gateway = createGatewayApp({
      config: loadGatewayConfig({ GATEWAY_INSTANCE_ID: 'gw-e2e-1' }),
      logger: createSilentLogger(),
      redis,
      snapshotManager,
      upstreamRegistry,
    });
    const gwPort = await listenEphemeral(gateway.app);
    gatewayUrl = `http://127.0.0.1:${gwPort}`;
  });

  afterAll(async () => {
    await gateway.shutdown();
    await Promise.all([userSvc.close(), orderSvc.close(), paymentSvc.close()]);
  });

  it('forwards GET, POST, PUT, PATCH, DELETE, and HEAD with upstream status codes', async () => {
    const getUsers = await fetch(`${gatewayUrl}/users`);
    expect(getUsers.status).toBe(200);
    expect((await getUsers.json()).service).toBe('user-service');

    const postOrder = await fetch(`${gatewayUrl}/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sku: 'GF-1', qty: 2 }),
    });
    expect(postOrder.status).toBe(201);
    expect((await postOrder.json()).data.payload).toEqual({ sku: 'GF-1', qty: 2 });

    const putOrder = await fetch(`${gatewayUrl}/orders/42`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'shipped' }),
    });
    expect(putOrder.status).toBe(200);
    expect((await putOrder.json()).method).toBe('PUT');

    const patchOrder = await fetch(`${gatewayUrl}/orders/42`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ qty: 3 }),
    });
    expect(patchOrder.status).toBe(200);
    expect((await patchOrder.json()).method).toBe('PATCH');

    const delOrder = await fetch(`${gatewayUrl}/orders/42`, { method: 'DELETE' });
    expect(delOrder.status).toBe(200);
    expect((await delOrder.json()).deleted).toBe(true);

    const headOrder = await fetch(`${gatewayUrl}/orders/42`, { method: 'HEAD' });
    expect(headOrder.status).toBe(200);

    const simErr = await fetch(`${gatewayUrl}/simulate/error?code=418`);
    expect(simErr.status).toBe(418);
  });

  it('propagates query params, correlation ID, and strips spoofed identity headers', async () => {
    const res = await fetch(`${gatewayUrl}/echo?foo=bar&n=2`, {
      headers: {
        'x-correlation-id': 'proxy-corr-42',
        'x-gateforge-tenant-id': 'evil-tenant',
        'x-gateforge-roles': 'superadmin',
      },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.query).toEqual({ foo: 'bar', n: '2' });
    expect(body.headers['x-correlation-id']).toBe('proxy-corr-42');
    expect(body.headers['x-gateforge-tenant-id']).toBeUndefined();
    expect(body.headers['x-gateforge-roles']).toBeUndefined();
  });

  it('streams large responses end-to-end', async () => {
    const res = await fetch(`${gatewayUrl}/stream/large?chunks=64&chunkSize=32768`);
    expect(res.status).toBe(200);
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.length).toBe(64 * 32768);
  });

  it('enforces maxBodyBytes (413), method restrictions (405), and path rejection (400)', async () => {
    const oversized = await fetch(`${gatewayUrl}/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(2048) }),
    });
    expect(oversized.status).toBe(413);

    const mna = await fetch(`${gatewayUrl}/users`, { method: 'DELETE' });
    expect(mna.status).toBe(405);
    expect(mna.headers.get('allow')).toContain('GET');

    const badPath = await new Promise((resolve) => {
      const url = new URL(gatewayUrl);
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: '/orders/../admin',
          method: 'GET',
        },
        (res) => resolve(res.statusCode),
      );
      req.end();
    });
    expect(badPath).toBe(400);
  });

  it('returns 504 on upstream timeout and 502 on unreachable upstream', async () => {
    const slow = await fetch(`${gatewayUrl}/simulate/delay?ms=600`);
    expect(slow.status).toBe(504);

    const dead = await fetch(`${gatewayUrl}/dead`);
    expect(dead.status).toBe(502);
  });

  it('supports atomic snapshot replacement without dropping previous valid config on invalid input', async () => {
    const prev = snapshotManager.getCurrent();
    expect(() => snapshotManager.replace({ version: 'bad' })).toThrow();
    expect(snapshotManager.getCurrent()).toBe(prev);

    const updated = buildSnapshotConfig(1);
    updated.version = '2.1.0-test';
    snapshotManager.replace(updated);

    const res = await fetch(`${gatewayUrl}/users`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-gateforge-config-version')).toBe('2.1.0-test');
  });
});
