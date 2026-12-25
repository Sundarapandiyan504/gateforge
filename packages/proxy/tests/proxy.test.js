import { describe, expect, it } from 'vitest';
import {
  BadGatewayError,
  ConfigurationError,
  TimeoutError,
  ValidationError,
} from '@gateforge/contracts';
import {
  UpstreamPoolRegistry,
  createSafeDnsLookup,
  extractMappedIpv4,
  isAlwaysBlockedMetadataIp,
  isPrivateOrReservedIp,
  mapUpstreamError,
  normalizeOrigin,
  sanitizeRequestHeaders,
  sanitizeResponseHeaders,
  validateIncomingHeaders,
  validateUpstreamDestination,
} from '../src/index.js';

const baseDefaults = {
  requestTimeoutMs: 5000,
  connectTimeoutMs: 2000,
  maxBodyBytes: 1024,
  allowedUpstreamOrigins: [],
  trustProxyHeaders: false,
};

describe('@gateforge/proxy unit checks', () => {
  it('enforces SSRF controls and origin allowlist on upstream destinations', () => {
    expect(normalizeOrigin('https://Api.Example.COM/base')).toBe('https://api.example.com:443');

    // Public HTTPS URL allowed when no allowlist specified
    expect(() =>
      validateUpstreamDestination(
        {
          id: 'pub',
          baseUrl: 'https://api.example.org',
          enabled: true,
          timeoutMs: 5000,
          connectTimeoutMs: 2000,
          maxConnections: 8,
          keepAliveTimeoutMs: 30000,
        },
        baseDefaults,
      ),
    ).not.toThrow();

    // Forbidden metadata endpoints ALWAYS blocked even if allowlisted
    expect(() =>
      validateUpstreamDestination(
        {
          id: 'meta',
          baseUrl: 'http://169.254.169.254/latest/meta-data',
          enabled: true,
          timeoutMs: 5000,
          connectTimeoutMs: 2000,
          maxConnections: 8,
          keepAliveTimeoutMs: 30000,
          allowedOrigins: ['http://169.254.169.254'],
        },
        baseDefaults,
      ),
    ).toThrow(ConfigurationError);

    // Loopback / private hosts rejected without explicit allowlist
    for (const url of [
      'http://127.0.0.1:4001',
      'http://localhost:4001',
      'http://10.0.0.5:8080',
      'http://192.168.1.10:8080',
      'file:///etc/passwd',
      'http://user:pass@api.example.org',
    ]) {
      expect(() =>
        validateUpstreamDestination(
          {
            id: 'bad',
            baseUrl: url,
            enabled: true,
            timeoutMs: 5000,
            connectTimeoutMs: 2000,
            maxConnections: 8,
            keepAliveTimeoutMs: 30000,
          },
          baseDefaults,
        ),
      ).toThrow(ConfigurationError);
    }

    // Explicitly allowlisted local mock service is permitted
    expect(() =>
      validateUpstreamDestination(
        {
          id: 'local-orders',
          baseUrl: 'http://127.0.0.1:4002',
          enabled: true,
          timeoutMs: 5000,
          connectTimeoutMs: 2000,
          maxConnections: 8,
          keepAliveTimeoutMs: 30000,
        },
        { ...baseDefaults, allowedUpstreamOrigins: ['http://127.0.0.1:4002'] },
      ),
    ).not.toThrow();
  });

  it('rejects smuggling-prone duplicate and mixed headers', () => {
    expect(() =>
      validateIncomingHeaders({
        'transfer-encoding': 'chunked',
        'content-length': '42',
      }),
    ).toThrow(ValidationError);

    expect(() =>
      validateIncomingHeaders(
        /** @type {import('node:http').IncomingHttpHeaders} */ (
          /** @type {unknown} */ ({ 'content-length': ['10', '20'] })
        ),
      ),
    ).toThrow(ValidationError);

    expect(() =>
      validateIncomingHeaders({
        'content-length': 'abc',
      }),
    ).toThrow(ValidationError);

    expect(() =>
      validateIncomingHeaders(
        /** @type {import('node:http').IncomingHttpHeaders} */ (
          /** @type {unknown} */ ({ host: ['a.example.com', 'b.example.com'] })
        ),
      ),
    ).toThrow(ValidationError);
  });

  it('strips hop-by-hop, spoofed identity, and untrusted forwarding headers', () => {
    const reqHeaders = sanitizeRequestHeaders({
      rawHeaders: {
        host: 'public.api.local',
        connection: 'keep-alive, x-custom-hop',
        'x-custom-hop': 'drop-me',
        'keep-alive': 'timeout=5',
        'proxy-authorization': 'secret',
        'x-gateforge-tenant-id': 'spoofed-tenant',
        'x-gateforge-roles': 'admin',
        'x-gateforge-internal-secret': 'spoofed',
        'x-forwarded-for': '1.2.3.4',
        forwarded: 'for=1.2.3.4',
        'x-client-header': 'keep-me',
      },
      upstreamHost: 'order-service:4002',
      correlationId: 'corr-123',
      clientIp: '203.0.113.5',
      protocol: 'http',
      trustProxyHeaders: false,
    });

    expect(reqHeaders.host).toBe('order-service:4002');
    expect(reqHeaders['x-correlation-id']).toBe('corr-123');
    expect(reqHeaders['x-forwarded-for']).toBe('203.0.113.5');
    expect(reqHeaders['x-forwarded-host']).toBe('public.api.local');
    expect(reqHeaders['x-client-header']).toBe('keep-me');
    expect(reqHeaders['x-custom-hop']).toBeUndefined();
    expect(reqHeaders.connection).toBeUndefined();
    expect(reqHeaders['x-gateforge-tenant-id']).toBeUndefined();
    expect(reqHeaders['x-gateforge-roles']).toBeUndefined();
    expect(reqHeaders['x-gateforge-internal-secret']).toBeUndefined();
    expect(reqHeaders.forwarded).toBeUndefined();

    const resHeaders = sanitizeResponseHeaders({
      connection: 'x-res-hop',
      'x-res-hop': 'drop',
      'transfer-encoding': 'chunked',
      'content-type': 'application/json',
    });
    expect(resHeaders['content-type']).toBe('application/json');
    expect(resHeaders['x-res-hop']).toBeUndefined();
    expect(resHeaders['transfer-encoding']).toBeUndefined();
  });

  it('maps Undici timeout and network errors predictably', () => {
    expect(mapUpstreamError({ code: 'UND_ERR_HEADERS_TIMEOUT' })).toBeInstanceOf(TimeoutError);
    expect(mapUpstreamError({ code: 'UND_ERR_CONNECT_TIMEOUT' })).toBeInstanceOf(TimeoutError);
    expect(mapUpstreamError({ code: 'ECONNREFUSED' })).toBeInstanceOf(BadGatewayError);
  });

  it('blocks IPv6 private/link-local and IPv4-mapped IPv6 addresses', () => {
    expect(extractMappedIpv4('::ffff:127.0.0.1')).toBe('127.0.0.1');
    expect(extractMappedIpv4('::ffff:7f00:1')).toBe('127.0.0.1');
    expect(extractMappedIpv4('::ffff:a9fe:a9fe')).toBe('169.254.169.254');

    expect(isAlwaysBlockedMetadataIp('169.254.169.254')).toBe(true);
    expect(isAlwaysBlockedMetadataIp('::ffff:169.254.169.254')).toBe(true);
    expect(isAlwaysBlockedMetadataIp('::ffff:a9fe:a9fe')).toBe(true);
    expect(isAlwaysBlockedMetadataIp('93.184.216.34')).toBe(false);

    for (const ip of ['::1', '::', 'fc00::1', 'fe80::1', '::ffff:10.0.0.5', '100.64.0.1']) {
      expect(isPrivateOrReservedIp(ip)).toBe(true);
    }
    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
  });

  it('enforces safe DNS lookup and prunes removed upstream pools', async () => {
    const safeLookup = createSafeDnsLookup({ allowPrivateIp: false });
    await new Promise((resolve) => {
      safeLookup('localhost', {}, (err) => {
        expect(err).toBeTruthy();
        resolve(undefined);
      });
    });

    const registry = new UpstreamPoolRegistry();
    registry.getPool(
      {
        id: 'u1',
        baseUrl: 'https://example.org',
        enabled: true,
        timeoutMs: 2000,
        connectTimeoutMs: 1000,
        maxConnections: 4,
        keepAliveTimeoutMs: 5000,
      },
      baseDefaults,
    );
    registry.getPool(
      {
        id: 'u2',
        baseUrl: 'https://example.com',
        enabled: true,
        timeoutMs: 2000,
        connectTimeoutMs: 1000,
        maxConnections: 4,
        keepAliveTimeoutMs: 5000,
      },
      baseDefaults,
    );
    expect(registry.size()).toBe(2);
    registry.prune(new Set(['u1']));
    expect(registry.size()).toBe(1);
    await registry.close();
    expect(registry.size()).toBe(0);
  });
});
