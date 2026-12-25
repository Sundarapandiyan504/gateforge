/**
 * Shared immutable constants for GateForge foundation services.
 */

export const ErrorCode = Object.freeze({
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  CONFIGURATION_ERROR: 'CONFIGURATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  CONFLICT: 'CONFLICT',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  RATE_LIMITED: 'RATE_LIMITED',
  RATE_LIMITER_UNAVAILABLE: 'RATE_LIMITER_UNAVAILABLE',
  BAD_GATEWAY: 'BAD_GATEWAY',
  TIMEOUT: 'TIMEOUT',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  DATABASE_ERROR: 'DATABASE_ERROR',
  REDIS_ERROR: 'REDIS_ERROR',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
});

export const ServiceStatus = Object.freeze({
  OK: 'ok',
  DEGRADED: 'degraded',
  UNAVAILABLE: 'unavailable',
});

export const Headers = Object.freeze({
  CORRELATION_ID: 'x-correlation-id',
  INSTANCE_ID: 'x-gateforge-instance-id',
});

export const LogLevel = Object.freeze({
  TRACE: 'trace',
  DEBUG: 'debug',
  INFO: 'info',
  WARN: 'warn',
  ERROR: 'error',
  FATAL: 'fatal',
  SILENT: 'silent',
});

/**
 * Standard correlation ID format: 8-64 URL-safe alphanumeric/hyphen/underscore characters.
 */
export const CORRELATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
