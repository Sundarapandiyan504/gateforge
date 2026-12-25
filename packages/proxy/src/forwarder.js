import { Transform } from 'node:stream';
import {
  BadGatewayError,
  PayloadTooLargeError,
  ServiceUnavailableError,
  TimeoutError,
} from '@gateforge/contracts';
import { applyPathRewrite } from '@gateforge/routing';
import {
  sanitizeRequestHeaders,
  sanitizeResponseHeaders,
  validateIncomingHeaders,
} from './headers.js';

const BODYLESS_METHODS = Object.freeze(new Set(['GET', 'HEAD']));

/**
 * Create a Transform stream that enforces a strict maximum byte limit without buffering.
 * @param {number} maxBytes
 * @returns {Transform}
 */
function createBodySizeLimiter(maxBytes) {
  let received = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (received > maxBytes) {
        callback(new PayloadTooLargeError(`Request body exceeds ${maxBytes} bytes.`));
        return;
      }
      callback(null, chunk);
    },
  });
}

/**
 * Map an Undici or network error to a normalized GateForge AppError.
 * @param {unknown} err
 * @returns {Error}
 */
export function mapUpstreamError(err) {
  if (
    err instanceof PayloadTooLargeError ||
    err instanceof ServiceUnavailableError ||
    err instanceof TimeoutError ||
    err instanceof BadGatewayError
  ) {
    return err;
  }

  const code =
    err !== null && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
      ? err.code
      : '';
  const name = err instanceof Error ? err.name : '';

  if (
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    code === 'UND_ERR_BODY_TIMEOUT' ||
    code === 'UND_ERR_ABORTED' ||
    name === 'TimeoutError'
  ) {
    return new TimeoutError('Upstream request timed out.', err);
  }

  return new BadGatewayError('Upstream connection or response failed.', err);
}

/**
 * Forward a streaming HTTP request to a resolved upstream via Undici connection pooling.
 * Propagates backpressure, enforces streaming body size limits, and cancels upstream work on client abort.
 * @param {object} options
 * @param {import('./registry.js').UpstreamPoolRegistry} options.registry
 * @param {import('@gateforge/contracts').UpstreamConfig} options.upstream
 * @param {import('@gateforge/routing').CompiledRoute} options.route
 * @param {import('@gateforge/contracts').GatewayDefaults} options.defaults
 * @param {string} options.method
 * @param {string} options.canonicalPath
 * @param {string} options.queryString
 * @param {import('node:http').IncomingHttpHeaders} options.rawHeaders
 * @param {import('node:stream').Readable} options.bodyStream
 * @param {string} options.correlationId
 * @param {string | undefined} options.clientIp
 * @param {string} options.protocol
 * @param {Record<string, string>} [options.trustedIdentityHeaders]
 * @param {AbortSignal} [options.clientAbortSignal]
 * @returns {Promise<{
 *   statusCode: number,
 *   headers: Record<string, string | string[]>,
 *   body: import('node:stream').Readable,
 *   abortController: AbortController,
 *   cleanup: () => void,
 * }>}
 */
export async function forwardRequest({
  registry,
  upstream,
  route,
  defaults,
  method,
  canonicalPath,
  queryString,
  rawHeaders,
  bodyStream,
  correlationId,
  clientIp,
  protocol,
  trustedIdentityHeaders,
  clientAbortSignal,
}) {
  validateIncomingHeaders(rawHeaders);

  const rewrittenPath = applyPathRewrite(canonicalPath, route.pathRewrite);
  if (rewrittenPath === null) {
    throw new BadGatewayError('Configured path rewrite produced an invalid target path.');
  }

  const maxBodyBytes = route.maxBodyBytes ?? defaults.maxBodyBytes;
  const contentLengthHeader = rawHeaders['content-length'];
  if (contentLengthHeader !== undefined) {
    const rawLen = Array.isArray(contentLengthHeader)
      ? contentLengthHeader[0]
      : contentLengthHeader;
    const declaredLength = Number(rawLen.trim());
    if (declaredLength > maxBodyBytes) {
      throw new PayloadTooLargeError(`Request body exceeds ${maxBodyBytes} bytes.`);
    }
  }

  const poolEntry = registry.getPool(upstream, defaults);
  const fullPath = `${poolEntry.basePath}${rewrittenPath}${queryString ? `?${queryString}` : ''}`;
  const requestTimeoutMs = route.timeoutMs ?? upstream.timeoutMs ?? defaults.requestTimeoutMs;
  const headers = sanitizeRequestHeaders({
    rawHeaders,
    upstreamHost: poolEntry.hostHeader,
    correlationId,
    clientIp,
    protocol,
    trustProxyHeaders: defaults.trustProxyHeaders,
  });
  if (trustedIdentityHeaders) {
    for (const [k, v] of Object.entries(trustedIdentityHeaders)) {
      headers[k.toLowerCase()] = v;
    }
  }

  const abortController = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    abortController.abort(new Error('Upstream deadline exceeded'));
  }, requestTimeoutMs);
  timer.unref?.();

  const onClientAbort = () => {
    if (!abortController.signal.aborted) {
      abortController.abort(clientAbortSignal?.reason);
    }
  };
  if (clientAbortSignal) {
    if (clientAbortSignal.aborted) {
      clearTimeout(timer);
      throw new BadGatewayError('Client disconnected before upstream request started.');
    }
    clientAbortSignal.addEventListener('abort', onClientAbort, { once: true });
  }

  const cleanup = () => {
    clearTimeout(timer);
    clientAbortSignal?.removeEventListener('abort', onClientAbort);
  };

  /** @type {import('node:stream').Readable | undefined} */
  let forwardBody;
  if (!BODYLESS_METHODS.has(method.toUpperCase())) {
    const limiter = createBodySizeLimiter(maxBodyBytes);
    bodyStream.pipe(limiter);
    forwardBody = limiter;
  }

  try {
    const response = await poolEntry.pool.request({
      path: fullPath,
      method: /** @type {import('undici').Dispatcher.HttpMethod} */ (method.toUpperCase()),
      headers,
      body: forwardBody,
      headersTimeout: requestTimeoutMs,
      bodyTimeout: requestTimeoutMs,
      signal: abortController.signal,
    });

    const sanitizedHeaders = sanitizeResponseHeaders(response.headers);
    return {
      statusCode: response.statusCode,
      headers: sanitizedHeaders,
      body: response.body,
      abortController,
      cleanup,
    };
  } catch (err) {
    cleanup();
    if (timedOut) {
      throw new TimeoutError(`Upstream deadline of ${requestTimeoutMs}ms exceeded.`, err);
    }
    throw mapUpstreamError(err);
  }
}
