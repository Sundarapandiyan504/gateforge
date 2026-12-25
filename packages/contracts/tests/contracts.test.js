import { describe, expect, it } from 'vitest';
import {
  AppError,
  ConflictError,
  ConfigurationError,
  DatabaseError,
  ErrorCode,
  ForbiddenError,
  NotFoundError,
  RedisError,
  ServiceUnavailableError,
  TimeoutError,
  UnauthorizedError,
  ValidationError,
  controlApiEnvSchema,
  formatErrorResponse,
  gatewayEnvSchema,
  healthResponseSchema,
  identifierSchema,
  parseEnv,
  resolveCorrelationId,
  withTimeout,
} from '../src/index.js';

describe('@gateforge/contracts', () => {
  it('validates gateway env with defaults and coerces ports', () => {
    const env = parseEnv(gatewayEnvSchema, {
      GATEWAY_PORT: '9000',
      REDIS_PORT: '6380',
      LOG_LEVEL: 'debug',
    });
    expect(env.GATEWAY_PORT).toBe(9000);
    expect(env.REDIS_PORT).toBe(6380);
    expect(env.LOG_LEVEL).toBe('debug');
    expect(env.GATEWAY_INSTANCE_ID).toBe('gateway-1');
  });

  it('rejects invalid env without leaking secret values', () => {
    expect(() =>
      parseEnv(controlApiEnvSchema, {
        PGPORT: 'not-a-port',
        PGPASSWORD: 'super-secret-value-123',
      }),
    ).toThrow(ConfigurationError);

    try {
      parseEnv(controlApiEnvSchema, {
        PGPORT: 'not-a-port',
        PGPASSWORD: 'super-secret-value-123',
      });
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigurationError);
      expect(String(err)).not.toContain('super-secret-value-123');
    }
  });

  it('validates identifiers strictly', () => {
    expect(identifierSchema.safeParse('tenant-demo_1.0').success).toBe(true);
    expect(identifierSchema.safeParse('../evil').success).toBe(false);
    expect(identifierSchema.safeParse('').success).toBe(false);
  });

  it('formats operational AppError subclasses safely', () => {
    expect(new ValidationError('bad input', [{ path: 'a', message: 'req' }]).statusCode).toBe(400);
    expect(new UnauthorizedError().statusCode).toBe(401);
    expect(new ForbiddenError().statusCode).toBe(403);
    expect(new NotFoundError().statusCode).toBe(404);
    expect(new ConflictError('exists').statusCode).toBe(409);
    expect(new ServiceUnavailableError().statusCode).toBe(503);
    expect(new TimeoutError().statusCode).toBe(504);

    const dbErr = new DatabaseError('password=secret failed');
    const dbResp = formatErrorResponse(dbErr, 'corr-1');
    expect(dbResp.statusCode).toBe(503);
    expect(dbResp.body.error.code).toBe(ErrorCode.DATABASE_ERROR);
    expect(dbResp.body.error.message).not.toContain('secret');

    const redisErr = new RedisError('AUTH secret failed');
    expect(formatErrorResponse(redisErr, 'corr-2').body.error.message).not.toContain('secret');

    const unknownResp = formatErrorResponse(new Error('raw stack detail'), 'corr-3');
    expect(unknownResp.statusCode).toBe(500);
    expect(unknownResp.body.error.code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(unknownResp.body.error.message).not.toContain('raw stack detail');

    expect(new AppError({ code: 'X', message: 'm', statusCode: 418 }).statusCode).toBe(418);
  });

  it('validates or generates correlation IDs', () => {
    expect(resolveCorrelationId('req_123-abc')).toBe('req_123-abc');
    expect(resolveCorrelationId(['first-valid', 'second'])).toBe('first-valid');
    const generated = resolveCorrelationId('bad header\r\ninjection');
    expect(generated).toMatch(/^[0-9a-f-]{36}$/i);
    expect(resolveCorrelationId(undefined)).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('validates health response schema', () => {
    const parsed = healthResponseSchema.parse({
      status: 'ok',
      service: 'gateway',
      instanceId: 'gateway-1',
      timestamp: new Date().toISOString(),
      uptimeSeconds: 1.5,
      checks: {
        redis: { status: 'ok', latencyMs: 0.8 },
      },
    });
    expect(parsed.status).toBe('ok');
  });

  it('enforces bounded timeout in withTimeout', async () => {
    await expect(withTimeout(async () => 'done', 200, 'fast')).resolves.toBe('done');
    await expect(
      withTimeout(() => new Promise((r) => setTimeout(() => r('slow'), 200)), 30, 'slow-op'),
    ).rejects.toThrow('slow-op timed out after 30ms');
  });
});
