import { Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { ServiceStatus, ValidationError } from '@gateforge/contracts';
import { createLogger } from '@gateforge/observability';
import { createGatewayApp } from '../src/app.js';
import { loadGatewayConfig } from '../src/config.js';

function createSilentLogger() {
  return createLogger({
    service: 'gateway',
    instanceId: 'gateway-test',
    level: 'silent',
    destination: new Writable({
      write(_c, _e, cb) {
        cb();
      },
    }),
  });
}

describe('@gateforge/gateway foundation', () => {
  it('returns 200 on liveness and readiness when Redis is healthy', async () => {
    const config = loadGatewayConfig({ GATEWAY_INSTANCE_ID: 'gw-test-1' });
    const redis = {
      checkHealth: vi.fn(async () => ({ status: ServiceStatus.OK, latencyMs: 1.2 })),
      close: vi.fn(async () => undefined),
    };
    const handle = createGatewayApp({ config, logger: createSilentLogger(), redis });

    const live = await handle.app.inject({ method: 'GET', url: '/health/live' });
    expect(live.statusCode).toBe(200);
    expect(live.json().service).toBe('gateway');
    expect(live.headers['x-gateforge-instance-id']).toBe('gw-test-1');
    expect(live.headers['x-correlation-id']).toBeTruthy();

    const ready = await handle.app.inject({ method: 'GET', url: '/health/ready' });
    expect(ready.statusCode).toBe(200);
    expect(ready.json().checks.redis.status).toBe('ok');

    await handle.shutdown();
    expect(redis.close).toHaveBeenCalledTimes(1);
  });

  it('returns 503 on readiness when Redis is unavailable without crashing liveness', async () => {
    const config = loadGatewayConfig({});
    const redis = {
      checkHealth: vi.fn(async () => ({
        status: ServiceStatus.UNAVAILABLE,
        latencyMs: 5,
        error: 'Redis unavailable',
      })),
      close: vi.fn(async () => undefined),
    };
    const handle = createGatewayApp({ config, logger: createSilentLogger(), redis });

    const live = await handle.app.inject({ method: 'GET', url: '/health/live' });
    expect(live.statusCode).toBe(200);

    const ready = await handle.app.inject({ method: 'GET', url: '/health/ready' });
    expect(ready.statusCode).toBe(503);
    expect(ready.json().status).toBe('unavailable');

    await handle.shutdown();
  });

  it('flips readiness to 503 during shutdown and formats errors cleanly', async () => {
    const config = loadGatewayConfig({});
    const redis = {
      checkHealth: vi.fn(async () => ({ status: ServiceStatus.OK, latencyMs: 0.5 })),
      close: vi.fn(async () => undefined),
    };
    const handle = createGatewayApp({ config, logger: createSilentLogger(), redis });

    handle.app.get('/boom', async () => {
      throw new ValidationError('bad query');
    });

    const errRes = await handle.app.inject({
      method: 'GET',
      url: '/boom',
      headers: { 'x-correlation-id': 'corr-test-1' },
    });
    expect(errRes.statusCode).toBe(400);
    expect(errRes.json().error.correlationId).toBe('corr-test-1');

    const notFound = await handle.app.inject({ method: 'GET', url: '/missing' });
    expect(notFound.statusCode).toBe(404);

    handle.markShuttingDown();
    expect(handle.isShuttingDown()).toBe(true);
    const duringShutdown = await handle.app.inject({ method: 'GET', url: '/health/ready' });
    expect(duringShutdown.statusCode).toBe(503);
    expect(duringShutdown.json().checks.lifecycle.error).toBe('Shutting down');

    await handle.shutdown();
    expect(redis.close).toHaveBeenCalledTimes(1);
  });
});
