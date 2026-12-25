import { Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { ServiceStatus } from '@gateforge/contracts';
import { createLogger } from '@gateforge/observability';
import { createControlApiApp } from '../src/app.js';
import { loadControlApiConfig } from '../src/config.js';

function createSilentLogger() {
  return createLogger({
    service: 'control-api',
    instanceId: 'ctrl-test',
    level: 'silent',
    destination: new Writable({
      write(_c, _e, cb) {
        cb();
      },
    }),
  });
}

describe('@gateforge/control-api foundation', () => {
  it('returns 200 on liveness and readiness when PostgreSQL and Redis are healthy', async () => {
    const config = loadControlApiConfig({ CONTROL_API_INSTANCE_ID: 'ctrl-1' });
    const database = {
      checkHealth: vi.fn(async () => ({ status: ServiceStatus.OK, latencyMs: 1.5 })),
      close: vi.fn(async () => undefined),
    };
    const redis = {
      checkHealth: vi.fn(async () => ({ status: ServiceStatus.OK, latencyMs: 0.9 })),
      close: vi.fn(async () => undefined),
    };
    const handle = createControlApiApp({
      config,
      logger: createSilentLogger(),
      database,
      redis,
    });

    const live = await handle.app.inject({ method: 'GET', url: '/health/live' });
    expect(live.statusCode).toBe(200);
    expect(live.json().service).toBe('control-api');

    const ready = await handle.app.inject({ method: 'GET', url: '/health/ready' });
    expect(ready.statusCode).toBe(200);
    expect(ready.json().checks.postgres.status).toBe('ok');
    expect(ready.json().checks.redis.status).toBe('ok');

    await handle.shutdown();
    expect(database.close).toHaveBeenCalledTimes(1);
    expect(redis.close).toHaveBeenCalledTimes(1);
  });

  it('returns 503 when PostgreSQL is unavailable while keeping liveness 200', async () => {
    const config = loadControlApiConfig({});
    const database = {
      checkHealth: vi.fn(async () => ({
        status: ServiceStatus.UNAVAILABLE,
        latencyMs: 3,
        error: 'Database unavailable',
      })),
      close: vi.fn(async () => undefined),
    };
    const redis = {
      checkHealth: vi.fn(async () => ({ status: ServiceStatus.OK, latencyMs: 0.7 })),
      close: vi.fn(async () => undefined),
    };
    const handle = createControlApiApp({
      config,
      logger: createSilentLogger(),
      database,
      redis,
    });

    const live = await handle.app.inject({ method: 'GET', url: '/health/live' });
    expect(live.statusCode).toBe(200);

    const ready = await handle.app.inject({ method: 'GET', url: '/health/ready' });
    expect(ready.statusCode).toBe(503);
    expect(ready.json().checks.postgres.status).toBe('unavailable');
    expect(ready.json().checks.redis.status).toBe('ok');

    await handle.shutdown();
  });
});
