import { Headers, ValidationError } from '@gateforge/contracts';

/**
 * Standard RFC 9110 hop-by-hop headers that must not be forwarded by a proxy.
 */
export const HOP_BY_HOP_HEADERS = Object.freeze(
  new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
  ]),
);

/**
 * Internal GateForge identity headers that must NEVER be trusted from external clients.
 */
export const INTERNAL_IDENTITY_HEADERS = Object.freeze(
  new Set([
    'x-gateforge-tenant-id',
    'x-gateforge-user-id',
    'x-gateforge-roles',
    'x-gateforge-scopes',
    'x-gateforge-auth-type',
    'x-gateforge-principal',
  ]),
);

/**
 * Untrusted client forwarding headers stripped when trustProxyHeaders is false.
 */
export const FORWARDING_HEADERS = Object.freeze(
  new Set(['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip']),
);

/**
 * Validate raw incoming headers against smuggling/malformed-header patterns.
 * Rejects duplicate Content-Length or simultaneous Transfer-Encoding + Content-Length.
 * @param {import('node:http').IncomingHttpHeaders} rawHeaders
 */
export function validateIncomingHeaders(rawHeaders) {
  const hasTransferEncoding = rawHeaders['transfer-encoding'] !== undefined;
  const contentLength = rawHeaders['content-length'];
  const hasContentLength = contentLength !== undefined;

  if (hasTransferEncoding && hasContentLength) {
    throw new ValidationError(
      'Request with both Transfer-Encoding and Content-Length headers is rejected.',
    );
  }

  if (Array.isArray(contentLength)) {
    const uniqueValues = new Set(contentLength.map((v) => v.trim()));
    if (uniqueValues.size > 1) {
      throw new ValidationError('Conflicting duplicate Content-Length headers rejected.');
    }
  }

  if (hasContentLength) {
    const value = Array.isArray(contentLength) ? contentLength[0] : contentLength;
    if (!/^\d+$/.test(value.trim())) {
      throw new ValidationError('Malformed Content-Length header.');
    }
  }

  const host = rawHeaders.host;
  if (Array.isArray(host) && host.length > 1) {
    throw new ValidationError('Duplicate Host headers rejected.');
  }
}

/**
 * Collect connection-specific header tokens named in the Connection header.
 * @param {import('node:http').IncomingHttpHeaders} headers
 * @returns {Set<string>}
 */
function collectConnectionTokens(headers) {
  /** @type {Set<string>} */
  const tokens = new Set();
  const conn = headers.connection;
  if (conn === undefined) {
    return tokens;
  }
  const values = Array.isArray(conn) ? conn : [conn];
  for (const val of values) {
    for (const part of val.split(',')) {
      const normalized = part.trim().toLowerCase();
      if (normalized) {
        tokens.add(normalized);
      }
    }
  }
  return tokens;
}

/**
 * Sanitize request headers before forwarding to an upstream target.
 * Removes hop-by-hop headers, spoofed internal identity headers, and untrusted forwarding headers.
 * @param {object} options
 * @param {import('node:http').IncomingHttpHeaders} options.rawHeaders
 * @param {string} options.upstreamHost
 * @param {string} options.correlationId
 * @param {string | undefined} options.clientIp
 * @param {string} options.protocol
 * @param {boolean} options.trustProxyHeaders
 * @returns {Record<string, string | string[]>}
 */
export function sanitizeRequestHeaders({
  rawHeaders,
  upstreamHost,
  correlationId,
  clientIp,
  protocol,
  trustProxyHeaders,
}) {
  const connectionTokens = collectConnectionTokens(rawHeaders);
  /** @type {Record<string, string | string[]>} */
  const out = {};

  for (const [rawKey, value] of Object.entries(rawHeaders)) {
    if (value === undefined) {
      continue;
    }
    const key = rawKey.toLowerCase();
    if (
      key === 'host' ||
      HOP_BY_HOP_HEADERS.has(key) ||
      connectionTokens.has(key) ||
      INTERNAL_IDENTITY_HEADERS.has(key) ||
      key.startsWith('x-gateforge-internal-')
    ) {
      continue;
    }
    if (!trustProxyHeaders && FORWARDING_HEADERS.has(key)) {
      continue;
    }
    out[key] = value;
  }

  out.host = upstreamHost;
  out[Headers.CORRELATION_ID] = correlationId;
  if (clientIp) {
    out['x-forwarded-for'] = clientIp;
  }
  out['x-forwarded-proto'] = protocol;
  const incomingHost = rawHeaders.host;
  if (typeof incomingHost === 'string' && incomingHost.trim()) {
    out['x-forwarded-host'] = incomingHost.trim();
  }

  return out;
}

/**
 * Sanitize upstream response headers by removing hop-by-hop and connection-nominated headers.
 * @param {import('node:http').IncomingHttpHeaders} upstreamHeaders
 * @returns {Record<string, string | string[]>}
 */
export function sanitizeResponseHeaders(upstreamHeaders) {
  const connectionTokens = collectConnectionTokens(upstreamHeaders);
  /** @type {Record<string, string | string[]>} */
  const out = {};

  for (const [rawKey, value] of Object.entries(upstreamHeaders)) {
    if (value === undefined) {
      continue;
    }
    const key = rawKey.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(key) || connectionTokens.has(key)) {
      continue;
    }
    out[key] = value;
  }

  return out;
}
