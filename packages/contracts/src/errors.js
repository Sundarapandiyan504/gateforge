import { ErrorCode } from './constants.js';

/**
 * @typedef {object} ApiErrorDetail
 * @property {string} path
 * @property {string} message
 */

/**
 * @typedef {object} ApiErrorPayload
 * @property {string} code
 * @property {string} message
 * @property {string | null} correlationId
 * @property {ApiErrorDetail[]} [details]
 */

/**
 * @typedef {object} ApiErrorEnvelope
 * @property {ApiErrorPayload} error
 */

/**
 * Base operational error class for GateForge applications and packages.
 */
export class AppError extends Error {
  /**
   * @param {object} options
   * @param {string} options.code
   * @param {string} options.message
   * @param {number} options.statusCode
   * @param {boolean} [options.expose]
   * @param {ApiErrorDetail[]} [options.details]
   * @param {unknown} [options.cause]
   */
  constructor({ code, message, statusCode, expose = true, details, cause }) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = this.constructor.name;
    this.code = code;
    this.statusCode = statusCode;
    this.expose = expose;
    this.details = details;
  }

  /**
   * Convert this error to a safe, serializable API error envelope.
   * @param {string | null} correlationId
   * @returns {ApiErrorEnvelope}
   */
  toResponse(correlationId) {
    /** @type {ApiErrorPayload} */
    const error = {
      code: this.code,
      message: this.expose ? this.message : 'An unexpected internal error occurred.',
      correlationId,
    };
    if (this.expose && this.details && this.details.length > 0) {
      error.details = this.details;
    }
    return { error };
  }
}

export class ValidationError extends AppError {
  /**
   * @param {string} message
   * @param {ApiErrorDetail[]} [details]
   * @param {unknown} [cause]
   */
  constructor(message, details, cause) {
    super({ code: ErrorCode.VALIDATION_ERROR, message, statusCode: 400, details, cause });
  }
}

export class ConfigurationError extends AppError {
  /**
   * @param {string} message
   * @param {ApiErrorDetail[]} [details]
   * @param {unknown} [cause]
   */
  constructor(message, details, cause) {
    super({
      code: ErrorCode.CONFIGURATION_ERROR,
      message,
      statusCode: 500,
      expose: false,
      details,
      cause,
    });
  }
}

export class UnauthorizedError extends AppError {
  /**
   * @param {string} [message]
   * @param {unknown} [cause]
   */
  constructor(message = 'Authentication required.', cause) {
    super({ code: ErrorCode.UNAUTHORIZED, message, statusCode: 401, cause });
  }
}

export class ForbiddenError extends AppError {
  /**
   * @param {string} [message]
   * @param {unknown} [cause]
   */
  constructor(message = 'Access denied.', cause) {
    super({ code: ErrorCode.FORBIDDEN, message, statusCode: 403, cause });
  }
}

export class NotFoundError extends AppError {
  /**
   * @param {string} [message]
   */
  constructor(message = 'Resource not found.') {
    super({ code: ErrorCode.NOT_FOUND, message, statusCode: 404 });
  }
}

export class ConflictError extends AppError {
  /**
   * @param {string} message
   */
  constructor(message) {
    super({ code: ErrorCode.CONFLICT, message, statusCode: 409 });
  }
}

export class MethodNotAllowedError extends AppError {
  /**
   * @param {string[]} allowedMethods
   * @param {string} [message]
   */
  constructor(allowedMethods, message = 'HTTP method not allowed for this route.') {
    super({ code: ErrorCode.METHOD_NOT_ALLOWED, message, statusCode: 405 });
    this.allowedMethods = allowedMethods;
  }
}

export class PayloadTooLargeError extends AppError {
  /**
   * @param {string} [message]
   */
  constructor(message = 'Request body exceeds maximum allowed size.') {
    super({ code: ErrorCode.PAYLOAD_TOO_LARGE, message, statusCode: 413 });
  }
}

export class RateLimitExceededError extends AppError {
  /**
   * @param {object} options
   * @param {number} options.retryAfterMs
   * @param {number} options.limit
   * @param {number} options.remaining
   * @param {number} options.resetAfterMs
   * @param {string} [options.message]
   */
  constructor({
    retryAfterMs,
    limit,
    remaining,
    resetAfterMs,
    message = 'Rate limit exceeded. Retry later.',
  }) {
    super({ code: ErrorCode.RATE_LIMITED, message, statusCode: 429 });
    this.retryAfterMs = retryAfterMs;
    this.limit = limit;
    this.remaining = remaining;
    this.resetAfterMs = resetAfterMs;
  }
}

export class RateLimiterUnavailableError extends AppError {
  /**
   * @param {string} [message]
   * @param {unknown} [cause]
   */
  constructor(message = 'Rate limiter backend unavailable.', cause) {
    super({
      code: ErrorCode.RATE_LIMITER_UNAVAILABLE,
      message,
      statusCode: 503,
      cause,
    });
  }
}

export class BadGatewayError extends AppError {
  /**
   * @param {string} [message]
   * @param {unknown} [cause]
   */
  constructor(message = 'Upstream request failed.', cause) {
    super({ code: ErrorCode.BAD_GATEWAY, message, statusCode: 502, cause });
  }
}

export class TimeoutError extends AppError {
  /**
   * @param {string} [message]
   * @param {unknown} [cause]
   */
  constructor(message = 'Operation timed out.', cause) {
    super({ code: ErrorCode.TIMEOUT, message, statusCode: 504, cause });
  }
}

export class ServiceUnavailableError extends AppError {
  /**
   * @param {string} [message]
   * @param {unknown} [cause]
   */
  constructor(message = 'Service temporarily unavailable.', cause) {
    super({ code: ErrorCode.SERVICE_UNAVAILABLE, message, statusCode: 503, cause });
  }
}

export class DatabaseError extends AppError {
  /**
   * @param {string} [message]
   * @param {unknown} [cause]
   */
  constructor(message = 'Database operation failed.', cause) {
    super({
      code: ErrorCode.DATABASE_ERROR,
      message,
      statusCode: 503,
      expose: false,
      cause,
    });
  }
}

export class RedisError extends AppError {
  /**
   * @param {string} [message]
   * @param {unknown} [cause]
   */
  constructor(message = 'Redis operation failed.', cause) {
    super({
      code: ErrorCode.REDIS_ERROR,
      message,
      statusCode: 503,
      expose: false,
      cause,
    });
  }
}

/**
 * Format any thrown value into a safe API error envelope and HTTP status code.
 * @param {unknown} err
 * @param {string | null} correlationId
 * @returns {{ statusCode: number, body: ApiErrorEnvelope }}
 */
export function formatErrorResponse(err, correlationId) {
  if (err instanceof AppError) {
    return {
      statusCode: err.statusCode,
      body: err.toResponse(correlationId),
    };
  }

  const candidateStatus =
    err !== null &&
    typeof err === 'object' &&
    'statusCode' in err &&
    typeof err.statusCode === 'number' &&
    err.statusCode >= 400 &&
    err.statusCode < 600
      ? err.statusCode
      : 500;

  if (candidateStatus >= 400 && candidateStatus < 500) {
    const message =
      err instanceof Error && err.message ? err.message : 'Request could not be processed.';
    return {
      statusCode: candidateStatus,
      body: {
        error: {
          code: ErrorCode.VALIDATION_ERROR,
          message,
          correlationId,
        },
      },
    };
  }

  return {
    statusCode: candidateStatus,
    body: {
      error: {
        code: ErrorCode.INTERNAL_ERROR,
        message: 'An unexpected internal error occurred.',
        correlationId,
      },
    },
  };
}
