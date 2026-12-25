import pino from 'pino';
import { Headers, resolveCorrelationId } from '@gateforge/contracts';

/**
 * Standard Pino redaction paths to prevent leaking secrets, credentials, or tokens.
 */
export const REDACT_PATHS = Object.freeze([
  'req.headers.authorization',
  'req.headers["x-api-key"]',
  'req.headers.cookie',
  'req.headers["proxy-authorization"]',
  'headers.authorization',
  'headers["x-api-key"]',
  'headers.cookie',
  'authorization',
  'apiKey',
  'api_key',
  'token',
  'jwt',
  'password',
  'pgPassword',
  'redisPassword',
  'PGPASSWORD',
  'REDIS_PASSWORD',
  'secret',
  '*.authorization',
  '*.apiKey',
  '*.api_key',
  '*.token',
  '*.jwt',
  '*.password',
  '*.secret',
]);

/**
 * @typedef {object} RequestContext
 * @property {string} correlationId
 * @property {bigint} startNs
 */

/** @type {WeakMap<object, RequestContext>} */
const requestContexts = new WeakMap();

/**
 * Return the validated correlation ID assigned to a request, if present.
 * @param {object} request
 * @returns {string | null}
 */
export function getCorrelationId(request) {
  return requestContexts.get(request)?.correlationId ?? null;
}

/**
 * Create a structured Pino logger configured with redaction and service context.
 * @param {object} options
 * @param {string} options.service
 * @param {string} options.instanceId
 * @param {string} [options.level]
 * @param {string} [options.env]
 * @param {import('pino').DestinationStream} [options.destination]
 * @returns {import('pino').Logger}
 */
export function createLogger({
  service,
  instanceId,
  level = 'info',
  env = 'development',
  destination,
}) {
  /** @type {import('pino').LoggerOptions} */
  const pinoOptions = {
    level,
    base: {
      service,
      instanceId,
      env,
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [...REDACT_PATHS],
      censor: '[REDACTED]',
    },
    serializers: {
      err: pino.stdSerializers.err,
      req: (req) => ({
        method: req.method,
        url: req.url,
        correlationId: getCorrelationId(req) ?? req.headers?.[Headers.CORRELATION_ID] ?? null,
      }),
      res: (res) => ({
        statusCode: res.statusCode,
      }),
    },
  };

  return destination ? pino(pinoOptions, destination) : pino(pinoOptions);
}

/**
 * Minimal Fastify-compatible request/reply surface for hook registration without coupling deps.
 * @typedef {object} HttpRequestLike
 * @property {string} method
 * @property {string} url
 * @property {Record<string, string | string[] | undefined>} headers
 */

/**
 * @typedef {object} HttpReplyLike
 * @property {number} statusCode
 * @property {(name: string, value: string) => unknown} header
 */

/**
 * @typedef {object} HookableAppLike
 * @property {(name: 'onRequest' | 'onResponse', fn: (req: HttpRequestLike, reply: HttpReplyLike) => Promise<void>) => unknown} addHook
 */

/**
 * Attach correlation ID resolution and safe request/response logging hooks to a Fastify instance.
 * @param {HookableAppLike} app
 * @param {import('pino').Logger} logger
 */
export function registerRequestLogging(app, logger) {
  app.addHook('onRequest', async (request, reply) => {
    const correlationId = resolveCorrelationId(request.headers[Headers.CORRELATION_ID]);
    request.headers[Headers.CORRELATION_ID] = correlationId;
    reply.header(Headers.CORRELATION_ID, correlationId);
    requestContexts.set(request, {
      correlationId,
      startNs: process.hrtime.bigint(),
    });
  });

  app.addHook('onResponse', async (request, reply) => {
    const ctx = requestContexts.get(request);
    const durationMs = ctx !== undefined ? Number(process.hrtime.bigint() - ctx.startNs) / 1e6 : 0;
    const level = reply.statusCode >= 500 ? 'error' : reply.statusCode >= 400 ? 'warn' : 'info';

    logger[level](
      {
        correlationId: ctx?.correlationId ?? null,
        method: request.method,
        url: request.url,
        statusCode: reply.statusCode,
        durationMs: Number(durationMs.toFixed(3)),
      },
      'request completed',
    );
  });
}
