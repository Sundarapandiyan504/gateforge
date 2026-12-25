import Fastify from 'fastify';
import { Headers, ServiceStatus, formatErrorResponse, withTimeout } from '@gateforge/contracts';
import {
  createMetricsRegistry,
  getCorrelationId,
  registerMetricsEndpoint,
  registerRequestLogging,
} from '@gateforge/observability';
import { registerActivationRoutes } from './modules/activation-routes.js';
import { registerPreviewRoutes } from './modules/preview-routes.js';
import { registerControlPlaneRoutes } from './routes.js';

/**
 * @typedef {object} ControlApiAppOptions
 * @property {import('@gateforge/contracts').ControlApiEnv} config
 * @property {import('@gateforge/observability').Logger} logger
 * @property {Pick<import('@gateforge/database').DatabaseClient, 'checkHealth' | 'close'>} database
 * @property {Pick<import('@gateforge/redis').RedisManager, 'checkHealth' | 'close'>} redis
 * @property {{
 *   store: ReturnType<typeof import('./store.js').createInMemoryControlPlaneStore>,
 *   previewStore?: ReturnType<typeof import('./modules/preview-store.js').createInMemoryPreviewStore> | ReturnType<typeof import('./modules/preview-store.js').createPostgresPreviewStore>,
 *   activationStore?: ReturnType<typeof import('./modules/activation-store.js').createPostgresActivationStore>,
 *   internalServiceToken?: string,
 *   replicaPublicKeys?: Readonly<Record<string, CryptoKey | import('jose').KeyObject>>,
 *   apiKeyService: ReturnType<typeof import('@gateforge/authentication').createApiKeyService>,
 *   authenticateAdmin: (request: import('fastify').FastifyRequest) => Promise<import('./admin-auth.js').AdminIdentity | null>,
 * }} [controlPlane]
 */

/**
 * @typedef {object} ControlApiAppHandle
 * @property {import('fastify').FastifyInstance} app
 * @property {() => boolean} isShuttingDown
 * @property {() => void} markShuttingDown
 * @property {() => Promise<void>} shutdown
 */

/**
 * Create the GateForge control-plane Fastify application foundation.
 * Independent from apps/gateway; coordinates PostgreSQL and Redis readiness.
 * @param {ControlApiAppOptions} options
 * @returns {ControlApiAppHandle}
 */
export function createControlApiApp({ config, logger, database, redis, controlPlane }) {
  const app = Fastify({
    logger: false,
    bodyLimit: 2 * 1024 * 1024,
  });

  let shuttingDown = false;
  /** @type {Promise<void> | null} */
  let shutdownPromise = null;

  registerRequestLogging(app, logger);
  const metrics = createMetricsRegistry({ service: 'control-api' });
  registerMetricsEndpoint(app, metrics);

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header(Headers.INSTANCE_ID, config.CONTROL_API_INSTANCE_ID);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('cache-control', 'no-store');
    return payload;
  });

  app.setErrorHandler((error, request, reply) => {
    const correlationId = getCorrelationId(request);
    const { statusCode, body } = formatErrorResponse(error, correlationId);
    if (statusCode >= 500) {
      logger.error({ err: error, correlationId, statusCode }, 'unhandled control-api error');
    }
    return reply.code(statusCode).send(body);
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send({
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found.',
        correlationId: getCorrelationId(request),
      },
    });
  });

  app.get('/health/live', async (_request, reply) => {
    /** @type {import('@gateforge/contracts').HealthResponse} */
    const body = {
      status: ServiceStatus.OK,
      service: 'control-api',
      instanceId: config.CONTROL_API_INSTANCE_ID,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Number(process.uptime().toFixed(3)),
    };
    return reply.code(200).send(body);
  });

  app.get('/health/ready', async (_request, reply) => {
    if (shuttingDown) {
      /** @type {import('@gateforge/contracts').HealthResponse} */
      const body = {
        status: ServiceStatus.UNAVAILABLE,
        service: 'control-api',
        instanceId: config.CONTROL_API_INSTANCE_ID,
        timestamp: new Date().toISOString(),
        uptimeSeconds: Number(process.uptime().toFixed(3)),
        checks: {
          lifecycle: {
            status: ServiceStatus.UNAVAILABLE,
            latencyMs: 0,
            error: 'Shutting down',
          },
        },
      };
      return reply.code(503).send(body);
    }

    const [postgresCheck, redisCheck] = await Promise.all([
      database.checkHealth(config.HEALTHCHECK_TIMEOUT_MS),
      redis.checkHealth(config.HEALTHCHECK_TIMEOUT_MS),
    ]);

    const ready =
      postgresCheck.status === ServiceStatus.OK && redisCheck.status === ServiceStatus.OK;

    /** @type {import('@gateforge/contracts').HealthResponse} */
    const body = {
      status: ready ? ServiceStatus.OK : ServiceStatus.UNAVAILABLE,
      service: 'control-api',
      instanceId: config.CONTROL_API_INSTANCE_ID,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Number(process.uptime().toFixed(3)),
      checks: {
        postgres: postgresCheck,
        redis: redisCheck,
      },
    };
    return reply.code(ready ? 200 : 503).send(body);
  });

  if (controlPlane) {
    registerControlPlaneRoutes({
      app,
      store: controlPlane.store,
      apiKeyService: controlPlane.apiKeyService,
      authenticateAdmin: controlPlane.authenticateAdmin,
    });
    if (controlPlane.previewStore) {
      registerPreviewRoutes({
        app,
        store: controlPlane.store,
        previewStore: controlPlane.previewStore,
        authenticateAdmin: controlPlane.authenticateAdmin,
      });
    }
    if (controlPlane.activationStore) {
      registerActivationRoutes({
        app,
        store: controlPlane.store,
        activationStore: controlPlane.activationStore,
        authenticateAdmin: controlPlane.authenticateAdmin,
        internalServiceToken: controlPlane.internalServiceToken ?? '',
        replicaPublicKeys: controlPlane.replicaPublicKeys,
      });
    }
  }

  /**
   * Flip readiness to unavailable first, then close Fastify, Redis, and PostgreSQL within timeout.
   * Safe to invoke multiple times.
   * @returns {Promise<void>}
   */
  function shutdown() {
    if (shutdownPromise) {
      return shutdownPromise;
    }
    shuttingDown = true;
    shutdownPromise = withTimeout(
      async () => {
        logger.info('control-api shutdown started');
        await app.close();
        await Promise.all([redis.close(), database.close()]);
        logger.info('control-api shutdown complete');
      },
      config.SHUTDOWN_TIMEOUT_MS,
      'control-api shutdown',
    );
    return shutdownPromise;
  }

  return {
    app,
    isShuttingDown: () => shuttingDown,
    markShuttingDown: () => {
      shuttingDown = true;
    },
    shutdown,
  };
}
