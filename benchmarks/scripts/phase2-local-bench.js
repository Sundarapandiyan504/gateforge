import { Writable } from 'node:stream';
import { performance } from 'node:perf_hooks';
import { ServiceStatus } from '@gateforge/contracts';
import { createOrderService } from '../../examples/order-service/src/app.js';
import { createGatewayApp } from '../../apps/gateway/src/app.js';
import { loadGatewayConfig } from '../../apps/gateway/src/config.js';
import { createLogger } from '@gateforge/observability';
import { UpstreamPoolRegistry, validateUpstreamDestination } from '@gateforge/proxy';
import { SnapshotManager, canonicalizeRequestTarget, matchRoute } from '@gateforge/routing';

/**
 * Preliminary local engineering measurements only (NOT a Kong/APISIX competitor benchmark).
 */
async function main() {
  const orderSvc = createOrderService({ instanceId: 'bench-order-1' });
  await orderSvc.listen({ host: '127.0.0.1', port: 0 });
  const orderAddr = orderSvc.server.address();
  if (!orderAddr || typeof orderAddr === 'string') {
    throw new Error('Order service address unavailable');
  }

  const snapshotManager = new SnapshotManager({ validateUpstream: validateUpstreamDestination });
  const snapshot = snapshotManager.replace({
    version: 'bench-1',
    defaults: {
      requestTimeoutMs: 5000,
      connectTimeoutMs: 2000,
      maxBodyBytes: 1024 * 1024,
      allowedUpstreamOrigins: [`http://127.0.0.1:${orderAddr.port}`],
      trustProxyHeaders: false,
    },
    upstreams: [{ id: 'orders', baseUrl: `http://127.0.0.1:${orderAddr.port}`, enabled: true }],
    routes: [
      {
        id: 'orders-by-id',
        name: 'orders by id',
        enabled: true,
        methods: ['GET'],
        host: '*',
        matchType: 'param',
        pathPattern: '/orders/:id',
        priority: 100,
        upstreamId: 'orders',
      },
      {
        id: 'stream-large',
        name: 'large stream',
        enabled: true,
        methods: ['GET'],
        host: '*',
        matchType: 'exact',
        pathPattern: '/stream/large',
        priority: 100,
        upstreamId: 'orders',
      },
    ],
  });

  const registry = new UpstreamPoolRegistry();
  const gateway = createGatewayApp({
    config: loadGatewayConfig({ GATEWAY_INSTANCE_ID: 'bench-gw-1' }),
    logger: createLogger({
      service: 'gateway',
      instanceId: 'bench-gw-1',
      level: 'silent',
      destination: new Writable({
        write(_c, _e, cb) {
          cb();
        },
      }),
    }),
    redis: {
      checkHealth: async () => ({ status: ServiceStatus.OK, latencyMs: 0.1 }),
      close: async () => undefined,
    },
    snapshotManager,
    upstreamRegistry: registry,
  });

  await gateway.app.listen({ host: '127.0.0.1', port: 0 });
  const gwAddr = gateway.app.server.address();
  if (!gwAddr || typeof gwAddr === 'string') {
    throw new Error('Gateway address unavailable');
  }

  const directUrl = `http://127.0.0.1:${orderAddr.port}/orders/42`;
  const proxyUrl = `http://127.0.0.1:${gwAddr.port}/orders/42`;
  const iterations = 100;

  try {
    // Warm-up
    for (let i = 0; i < 10; i += 1) {
      await fetch(directUrl).then((r) => r.arrayBuffer());
      await fetch(proxyUrl).then((r) => r.arrayBuffer());
    }

    const directSamples = [];
    for (let i = 0; i < iterations; i += 1) {
      const t0 = performance.now();
      await fetch(directUrl).then((r) => r.arrayBuffer());
      directSamples.push(performance.now() - t0);
    }

    const proxySamples = [];
    for (let i = 0; i < iterations; i += 1) {
      const t0 = performance.now();
      await fetch(proxyUrl).then((r) => r.arrayBuffer());
      proxySamples.push(performance.now() - t0);
    }

    const routeStart = performance.now();
    for (let i = 0; i < 10000; i += 1) {
      const t = canonicalizeRequestTarget('/orders/42');
      if (t.ok) {
        matchRoute(snapshot.routeIndex, {
          host: 'api.local',
          method: 'GET',
          canonicalPath: t.canonicalPath,
        });
      }
    }
    const routeAvgUs = ((performance.now() - routeStart) * 1000) / 10000;

    const rssBefore = process.memoryUsage().rss;
    const streamBuf = await fetch(
      `http://127.0.0.1:${gwAddr.port}/stream/large?chunks=64&chunkSize=65536`,
    ).then((r) => r.arrayBuffer());
    const rssAfter = process.memoryUsage().rss;

    const p50 = (/** @type {number[]} */ arr) =>
      [...arr].sort((a, b) => a - b)[Math.floor(arr.length * 0.5)];
    const p95 = (/** @type {number[]} */ arr) =>
      [...arr].sort((a, b) => a - b)[Math.floor(arr.length * 0.95)];

    console.log(
      JSON.stringify(
        {
          note: 'Preliminary local single-process measurements only (not Kong/APISIX benchmark)',
          iterations,
          directMs: {
            p50: Number(p50(directSamples).toFixed(3)),
            p95: Number(p95(directSamples).toFixed(3)),
          },
          proxiedMs: {
            p50: Number(p50(proxySamples).toFixed(3)),
            p95: Number(p95(proxySamples).toFixed(3)),
          },
          routingLookupAvgUs: Number(routeAvgUs.toFixed(3)),
          streamBytes: streamBuf.byteLength,
          rssDeltaMb: Number(((rssAfter - rssBefore) / (1024 * 1024)).toFixed(2)),
        },
        null,
        2,
      ),
    );
  } finally {
    await gateway.shutdown();
    await orderSvc.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
