import dns from 'node:dns';
import net from 'node:net';
import { ConfigurationError } from '@gateforge/contracts';

const METADATA_HOSTNAMES = Object.freeze(new Set(['metadata.google.internal', 'metadata.goog']));

/**
 * Normalize an origin string to `protocol//hostname:effectivePort`.
 * @param {string} rawUrl
 * @returns {string}
 */
export function normalizeOrigin(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (err) {
    throw new ConfigurationError(`Invalid URL "${rawUrl}".`, undefined, err);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ConfigurationError(
      `Unsupported upstream protocol "${parsed.protocol}". Only http: and https: are allowed.`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new ConfigurationError('Upstream URL must not embed credentials.');
  }
  if (parsed.hash) {
    throw new ConfigurationError('Upstream URL must not contain a fragment.');
  }
  const effectivePort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  return `${parsed.protocol}//${parsed.hostname.toLowerCase()}:${effectivePort}`;
}

/**
 * Extract an embedded IPv4 address from an IPv4-mapped IPv6 literal (`::ffff:a.b.c.d` or `::ffff:x:y`).
 * @param {string} ip
 * @returns {string | null}
 */
export function extractMappedIpv4(ip) {
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const dotted = lower.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted && net.isIPv4(dotted[1])) {
    return dotted[1];
  }
  const hex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

/**
 * Classify whether an IPv4 address is a cloud metadata / link-local address (always blocked).
 * @param {string} ip
 * @returns {boolean}
 */
export function isAlwaysBlockedMetadataIp(ip) {
  const clean = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = extractMappedIpv4(clean);
  const candidate = mapped ?? clean;
  if (net.isIPv4(candidate)) {
    const [a, b] = candidate.split('.').map(Number);
    return a === 169 && b === 254;
  }
  return false;
}

/**
 * Classify whether an IPv4 or IPv6 address belongs to loopback, private, unspecified, or link-local ranges.
 * Handles IPv4-mapped IPv6 addresses consistently.
 * @param {string} ip
 * @returns {boolean}
 */
export function isPrivateOrReservedIp(ip) {
  const clean = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = extractMappedIpv4(clean);
  const candidate = mapped ?? clean;

  if (net.isIPv4(candidate)) {
    const [a, b] = candidate.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) {
      return true;
    }
    if (a === 169 && b === 254) {
      return true;
    }
    if (a === 172 && b >= 16 && b <= 31) {
      return true;
    }
    if (a === 192 && b === 168) {
      return true;
    }
    if (a === 100 && b >= 64 && b <= 127) {
      return true;
    }
    return false;
  }

  if (net.isIPv6(candidate)) {
    if (candidate === '::' || candidate === '::1') {
      return true;
    }
    // Unique local (fc00::/7) and link-local (fe80::/10)
    const firstHextet = parseInt(candidate.split(':')[0] || '0', 16);
    if ((firstHextet & 0xfe00) === 0xfc00) {
      return true;
    }
    if ((firstHextet & 0xffc0) === 0xfe80) {
      return true;
    }
    return false;
  }

  return false;
}

/**
 * Check whether a hostname literal refers to a blocked private/loopback/metadata target.
 * @param {string} hostname
 * @returns {boolean}
 */
function isPrivateOrLoopbackHost(hostname) {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (lower === 'localhost' || lower.endsWith('.localhost') || METADATA_HOSTNAMES.has(lower)) {
    return true;
  }
  return isPrivateOrReservedIp(lower);
}

/**
 * Validate an upstream configuration against SSRF and explicit destination allowlist controls.
 * Private/loopback targets are rejected unless explicitly listed in allowedOrigins.
 * Cloud metadata/link-local addresses are ALWAYS rejected.
 * @param {import('@gateforge/contracts').UpstreamConfig} upstream
 * @param {import('@gateforge/contracts').GatewayDefaults} defaults
 */
export function validateUpstreamDestination(upstream, defaults) {
  const origin = normalizeOrigin(upstream.baseUrl);
  const parsed = new URL(upstream.baseUrl);
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  if (METADATA_HOSTNAMES.has(hostname) || isAlwaysBlockedMetadataIp(hostname)) {
    throw new ConfigurationError(
      `Upstream "${upstream.id}" points to a forbidden metadata/link-local address.`,
    );
  }

  const allowlistSource =
    upstream.allowedOrigins && upstream.allowedOrigins.length > 0
      ? upstream.allowedOrigins
      : defaults.allowedUpstreamOrigins;

  const normalizedAllowlist = new Set(allowlistSource.map((item) => normalizeOrigin(item)));

  if (normalizedAllowlist.size > 0) {
    if (!normalizedAllowlist.has(origin)) {
      throw new ConfigurationError(
        `Upstream "${upstream.id}" origin "${origin}" is not in allowedUpstreamOrigins.`,
      );
    }
    return;
  }

  if (isPrivateOrLoopbackHost(hostname)) {
    throw new ConfigurationError(
      `Upstream "${upstream.id}" targets private/loopback host "${hostname}" without explicit allowedUpstreamOrigins entry.`,
    );
  }
}

/**
 * Create a DNS lookup function enforced at TCP socket connection time to prevent DNS rebinding.
 * Always rejects cloud metadata/link-local IPs. Rejects private/reserved IPs unless the hostname
 * was explicitly allowlisted.
 * @param {object} options
 * @param {boolean} options.allowPrivateIp
 * @returns {typeof dns.lookup}
 */
export function createSafeDnsLookup({ allowPrivateIp }) {
  /**
   * @param {string} hostname
   * @param {dns.LookupOptions} options
   * @param {(err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void} callback
   */
  const safeLookup = (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) {
        callback(err, '');
        return;
      }
      const list = Array.isArray(addresses) ? addresses : [];
      if (list.length === 0) {
        callback(new Error(`DNS returned no addresses for "${hostname}".`), '');
        return;
      }

      for (const entry of list) {
        if (isAlwaysBlockedMetadataIp(entry.address)) {
          callback(
            new Error(
              `SSRF blocked: "${hostname}" resolved to forbidden metadata IP "${entry.address}".`,
            ),
            '',
          );
          return;
        }
        if (!allowPrivateIp && isPrivateOrReservedIp(entry.address)) {
          callback(
            new Error(
              `SSRF blocked: "${hostname}" resolved to disallowed private/reserved IP "${entry.address}".`,
            ),
            '',
          );
          return;
        }
      }

      if (options.all) {
        callback(null, list);
      } else {
        callback(null, list[0].address, list[0].family);
      }
    });
  };

  return /** @type {typeof dns.lookup} */ (safeLookup);
}
