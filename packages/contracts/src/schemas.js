import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { CORRELATION_ID_PATTERN, LogLevel, ServiceStatus } from './constants.js';
import { ConfigurationError } from './errors.js';

const coercedPort = z.coerce.number().int().min(1).max(65535);
const coercedPositiveMs = z.coerce.number().int().min(50).max(120000);

export const logLevelSchema = z.enum([
  LogLevel.TRACE,
  LogLevel.DEBUG,
  LogLevel.INFO,
  LogLevel.WARN,
  LogLevel.ERROR,
  LogLevel.FATAL,
  LogLevel.SILENT,
]);

export const nodeEnvSchema = z.enum(['development', 'test', 'production']);

/**
 * Validated configuration identifier (slug-safe for configs, tenants, instances).
 */
export const identifierSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/,
    'Must start with alphanumeric and contain only a-z, A-Z, 0-9, ., _, -',
  );

export const postgresEnvSchema = z.object({
  PGHOST: z.string().min(1).default('127.0.0.1'),
  PGPORT: coercedPort.default(5432),
  PGDATABASE: z.string().min(1).default('gateforge'),
  PGUSER: z.string().min(1).default('gateforge_dev'),
  PGPASSWORD: z.string().default(''),
  PGPOOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  PG_CONNECT_TIMEOUT_MS: coercedPositiveMs.default(5000),
  PG_STATEMENT_TIMEOUT_MS: coercedPositiveMs.default(5000),
});

export const redisEnvSchema = z.object({
  REDIS_HOST: z.string().min(1).default('127.0.0.1'),
  REDIS_PORT: coercedPort.default(6379),
  REDIS_PASSWORD: z.string().optional().default(''),
  REDIS_DB: z.coerce.number().int().min(0).max(15).default(0),
  REDIS_CONNECT_TIMEOUT_MS: coercedPositiveMs.default(5000),
  REDIS_COMMAND_TIMEOUT_MS: coercedPositiveMs.default(2000),
  REDIS_MAX_RETRIES: z.coerce.number().int().min(0).max(20).default(5),
});

export const baseRuntimeEnvSchema = z.object({
  NODE_ENV: nodeEnvSchema.default('development'),
  LOG_LEVEL: logLevelSchema.default('info'),
  SHUTDOWN_TIMEOUT_MS: coercedPositiveMs.default(10000),
  HEALTHCHECK_TIMEOUT_MS: coercedPositiveMs.default(2000),
});

export const gatewayEnvSchema = baseRuntimeEnvSchema.merge(redisEnvSchema).extend({
  GATEWAY_HOST: z.string().min(1).default('0.0.0.0'),
  GATEWAY_PORT: coercedPort.default(8080),
  GATEWAY_INSTANCE_ID: identifierSchema.default('gateway-1'),
  GATEWAY_CONFIG_PATH: z.string().min(1).optional(),
});

export const controlApiEnvSchema = baseRuntimeEnvSchema
  .merge(postgresEnvSchema)
  .merge(redisEnvSchema)
  .extend({
    CONTROL_API_HOST: z.string().min(1).default('0.0.0.0'),
    CONTROL_API_PORT: coercedPort.default(8090),
    CONTROL_API_INSTANCE_ID: identifierSchema.default('control-api-1'),
  });

export const mockServiceEnvSchema = baseRuntimeEnvSchema.extend({
  SERVICE_HOST: z.string().min(1).default('0.0.0.0'),
  SERVICE_PORT: coercedPort.default(4001),
  SERVICE_INSTANCE_ID: identifierSchema.default('mock-1'),
});

export const dependencyCheckSchema = z.object({
  status: z.enum([ServiceStatus.OK, ServiceStatus.UNAVAILABLE]),
  latencyMs: z.number().nonnegative(),
  error: z.string().optional(),
});

export const healthResponseSchema = z.object({
  status: z.enum([ServiceStatus.OK, ServiceStatus.DEGRADED, ServiceStatus.UNAVAILABLE]),
  service: z.string().min(1),
  instanceId: z.string().min(1),
  timestamp: z.string(),
  uptimeSeconds: z.number().nonnegative(),
  checks: z.record(z.string(), dependencyCheckSchema).optional(),
});

export const apiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    correlationId: z.string().nullable(),
    details: z
      .array(
        z.object({
          path: z.string(),
          message: z.string(),
        }),
      )
      .optional(),
  }),
});

/**
 * Minimal structured logger contract shared across packages without coupling to Pino.
 * @typedef {object} LoggerLike
 * @property {(obj: Record<string, unknown> | string, msg?: string) => void} info
 * @property {(obj: Record<string, unknown> | string, msg?: string) => void} warn
 * @property {(obj: Record<string, unknown> | string, msg?: string) => void} error
 */

/**
 * @typedef {z.infer<typeof postgresEnvSchema>} PostgresEnv
 * @typedef {z.infer<typeof redisEnvSchema>} RedisEnv
 * @typedef {z.infer<typeof gatewayEnvSchema>} GatewayEnv
 * @typedef {z.infer<typeof controlApiEnvSchema>} ControlApiEnv
 * @typedef {z.infer<typeof mockServiceEnvSchema>} MockServiceEnv
 * @typedef {z.infer<typeof dependencyCheckSchema>} DependencyCheck
 * @typedef {z.infer<typeof healthResponseSchema>} HealthResponse
 */

/**
 * Parse and validate environment variables using a Zod schema.
 * Never includes secret values in error messages.
 * @template {z.ZodTypeAny} T
 * @param {T} schema
 * @param {Record<string, string | undefined>} rawEnv
 * @returns {z.infer<T>}
 */
export function parseEnv(schema, rawEnv) {
  const result = schema.safeParse(rawEnv);
  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      path: issue.path.join('.') || 'env',
      message: issue.message,
    }));
    const fields = details.map((d) => d.path).join(', ');
    throw new ConfigurationError(`Invalid environment configuration: ${fields}`, details);
  }
  return result.data;
}

/**
 * Validate an incoming correlation ID or generate a fresh UUIDv4.
 * @param {string | string[] | undefined} candidate
 * @returns {string}
 */
export function resolveCorrelationId(candidate) {
  const raw = Array.isArray(candidate) ? candidate[0] : candidate;
  if (typeof raw === 'string' && CORRELATION_ID_PATTERN.test(raw.trim())) {
    return raw.trim();
  }
  return randomUUID();
}

/**
 * Execute an async operation with a hard timeout limit.
 * @template T
 * @param {() => Promise<T>} fn
 * @param {number} timeoutMs
 * @param {string} label
 * @returns {Promise<T>}
 */
export async function withTimeout(fn, timeoutMs, label) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  try {
    return await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
