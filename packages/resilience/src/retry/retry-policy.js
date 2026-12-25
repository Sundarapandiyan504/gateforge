import { SAFE_HTTP_METHODS } from '@gateforge/contracts';

/**
 * Compute bounded exponential backoff with jitter capped to remaining request deadline.
 * @param {object} options
 * @param {number} options.attempt Zero-based retry attempt index (0 = first retry)
 * @param {number} options.initialBackoffMs
 * @param {number} options.maxBackoffMs
 * @param {number} options.remainingDeadlineMs
 * @param {() => number} [options.random]
 * @returns {number}
 */
export function computeRetryBackoffMs({
  attempt,
  initialBackoffMs,
  maxBackoffMs,
  remainingDeadlineMs,
  random = Math.random,
}) {
  const exponential = Math.min(maxBackoffMs, initialBackoffMs * 2 ** attempt);
  const jittered = Math.floor(exponential * (0.5 + random() * 0.5));
  return Math.max(0, Math.min(jittered, remainingDeadlineMs));
}

/**
 * Determine whether a failed upstream request is strictly eligible for retry.
 * Never retries non-idempotent POST by default, non-replayable streams, started responses,
 * client disconnects, exhausted deadlines, or non-retryable client errors.
 * @param {object} params
 * @param {boolean} params.enabled
 * @param {number} params.attempt Zero-based attempt count completed so far (1 after initial attempt)
 * @param {number} params.maxAttempts Total maximum attempts including initial attempt
 * @param {string} params.method
 * @param {boolean} params.allowNonIdempotent
 * @param {boolean} params.bodyReplayable
 * @param {boolean} params.responseStarted
 * @param {boolean} params.clientAborted
 * @param {number} params.remainingDeadlineMs
 * @param {number} [params.statusCode]
 * @param {string} [params.errorCode]
 * @param {readonly number[]} [params.retryableStatuses]
 * @returns {{ eligible: boolean, reason: string }}
 */
export function isRetryEligible({
  enabled,
  attempt,
  maxAttempts,
  method,
  allowNonIdempotent,
  bodyReplayable,
  responseStarted,
  clientAborted,
  remainingDeadlineMs,
  statusCode,
  errorCode,
  retryableStatuses = [502, 503, 504],
}) {
  if (!enabled) {
    return { eligible: false, reason: 'RETRY_DISABLED' };
  }
  if (attempt >= maxAttempts) {
    return { eligible: false, reason: 'MAX_ATTEMPTS_REACHED' };
  }
  if (clientAborted) {
    return { eligible: false, reason: 'CLIENT_ABORTED' };
  }
  if (responseStarted) {
    return { eligible: false, reason: 'RESPONSE_ALREADY_STARTED' };
  }
  if (remainingDeadlineMs <= 0) {
    return { eligible: false, reason: 'DEADLINE_EXHAUSTED' };
  }
  if (!bodyReplayable) {
    return { eligible: false, reason: 'BODY_NOT_REPLAYABLE' };
  }
  if (
    !SAFE_HTTP_METHODS.has(/** @type {'GET' | 'HEAD' | 'OPTIONS'} */ (method.toUpperCase())) &&
    !allowNonIdempotent
  ) {
    return { eligible: false, reason: 'METHOD_NOT_SAFE' };
  }

  const retryableErrors = new Set([
    'ECONNREFUSED',
    'ECONNRESET',
    'ENOTFOUND',
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_SOCKET',
  ]);
  if (errorCode && retryableErrors.has(errorCode)) {
    return { eligible: true, reason: 'RETRYABLE_NETWORK_ERROR' };
  }
  if (typeof statusCode === 'number' && retryableStatuses.includes(statusCode)) {
    return { eligible: true, reason: 'RETRYABLE_STATUS_CODE' };
  }

  return { eligible: false, reason: 'NON_RETRYABLE_OUTCOME' };
}
