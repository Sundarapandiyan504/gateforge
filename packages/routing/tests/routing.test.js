import { describe, expect, it } from 'vitest';
import { ConfigurationError } from '@gateforge/contracts';
import {
  SnapshotManager,
  applyPathRewrite,
  buildCompiledSnapshot,
  canonicalizeRequestTarget,
  matchRoute,
  normalizeHost,
} from '../src/index.js';

function makeBaseConfig() {
  return {
    version: '1.0.0',
    defaults: {
      requestTimeoutMs: 5000,
      connectTimeoutMs: 2000,
      maxBodyBytes: 1024 * 1024,
      allowedUpstreamOrigins: ['http://orders.internal:4002', 'http://users.internal:4001'],
      trustProxyHeaders: false,
    },
    upstreams: [
      { id: 'orders', baseUrl: 'http://orders.internal:4002', enabled: true },
      { id: 'users', baseUrl: 'http://users.internal:4001', enabled: true },
      { id: 'disabled-up', baseUrl: 'http://disabled.internal:4009', enabled: false },
    ],
    routes: [
      {
        id: 'orders-exact',
        name: 'Orders summary',
        enabled: true,
        methods: ['GET'],
        host: 'api.example.com',
        matchType: 'exact',
        pathPattern: '/orders/summary',
        priority: 100,
        upstreamId: 'orders',
      },
      {
        id: 'orders-param',
        name: 'Order by id',
        enabled: true,
        methods: ['GET', 'DELETE'],
        host: 'api.example.com',
        matchType: 'param',
        pathPattern: '/orders/:orderId',
        priority: 100,
        upstreamId: 'orders',
      },
      {
        id: 'orders-prefix',
        name: 'Orders prefix',
        enabled: true,
        methods: ['GET'],
        host: 'api.example.com',
        matchType: 'prefix',
        pathPattern: '/orders/reports',
        priority: 50,
        upstreamId: 'orders',
      },
      {
        id: 'orders-wildcard',
        name: 'Orders wildcard',
        enabled: true,
        methods: ['GET'],
        host: 'api.example.com',
        matchType: 'wildcard',
        pathPattern: '/orders/*',
        priority: 10,
        upstreamId: 'orders',
      },
      {
        id: 'users-disabled',
        name: 'Disabled route',
        enabled: false,
        methods: ['GET'],
        host: '*',
        matchType: 'exact',
        pathPattern: '/disabled',
        priority: 100,
        upstreamId: 'users',
      },
    ],
  };
}

describe('@gateforge/routing', () => {
  it('canonicalizes valid targets and rejects ambiguous or malicious paths', () => {
    expect(canonicalizeRequestTarget('/orders/42/?expand=items')).toEqual({
      ok: true,
      canonicalPath: '/orders/42',
      queryString: 'expand=items',
      rawPath: '/orders/42/',
      hadTrailingSlash: true,
    });
    expect(canonicalizeRequestTarget('/')).toEqual({
      ok: true,
      canonicalPath: '/',
      queryString: '',
      rawPath: '/',
      hadTrailingSlash: false,
    });

    const rejected = [
      '',
      'http://evil.com/orders',
      '/orders/../admin',
      '/orders/%2e%2e/admin',
      '/orders/%2fadmin',
      '/orders/%5cadmin',
      '/orders//42',
      '/orders\\42',
      '/orders/%E0%A4%A',
      '/orders/%00',
      '/orders/42#frag',
      '/orders/\n42',
    ];
    for (const target of rejected) {
      expect(canonicalizeRequestTarget(target).ok).toBe(false);
    }
  });

  it('normalizes valid hosts and rejects malformed Host headers', () => {
    expect(normalizeHost('API.Example.COM:8080')).toBe('api.example.com');
    expect(normalizeHost('[::1]:8080')).toBe('[::1]');
    expect(normalizeHost(['a.com', 'b.com'])).toBeNull();
    expect(normalizeHost('evil.com/path')).toBeNull();
    expect(normalizeHost('user@evil.com')).toBeNull();
    expect(normalizeHost('   ')).toBeNull();
  });

  it('matches exact > param > prefix > wildcard with deterministic priority', () => {
    const snapshot = buildCompiledSnapshot(makeBaseConfig());

    const exact = matchRoute(snapshot.routeIndex, {
      host: 'api.example.com',
      method: 'GET',
      canonicalPath: '/orders/summary',
    });
    expect(exact.kind).toBe('matched');
    if (exact.kind === 'matched') {
      expect(exact.route.id).toBe('orders-exact');
    }

    const param = matchRoute(snapshot.routeIndex, {
      host: 'api.example.com',
      method: 'GET',
      canonicalPath: '/orders/42',
    });
    expect(param.kind).toBe('matched');
    if (param.kind === 'matched') {
      expect(param.route.id).toBe('orders-param');
      expect(param.params).toEqual({ orderId: '42' });
    }

    const prefix = matchRoute(snapshot.routeIndex, {
      host: 'api.example.com',
      method: 'GET',
      canonicalPath: '/orders/reports/monthly',
    });
    expect(prefix.kind).toBe('matched');
    if (prefix.kind === 'matched') {
      expect(prefix.route.id).toBe('orders-prefix');
    }

    const wildcard = matchRoute(snapshot.routeIndex, {
      host: 'api.example.com',
      method: 'GET',
      canonicalPath: '/orders/a/b/c',
    });
    expect(wildcard.kind).toBe('matched');
    if (wildcard.kind === 'matched') {
      expect(wildcard.route.id).toBe('orders-wildcard');
      expect(wildcard.params).toEqual({ '*': 'a/b/c' });
    }
  });

  it('returns method_not_allowed with sorted Allow methods and ignores disabled routes', () => {
    const snapshot = buildCompiledSnapshot(makeBaseConfig());

    const mna = matchRoute(snapshot.routeIndex, {
      host: 'api.example.com',
      method: 'POST',
      canonicalPath: '/orders/42',
    });
    expect(mna).toEqual({ kind: 'method_not_allowed', allowedMethods: ['DELETE', 'GET'] });

    const disabled = matchRoute(snapshot.routeIndex, {
      host: 'api.example.com',
      method: 'GET',
      canonicalPath: '/disabled',
    });
    expect(disabled.kind).toBe('not_found');

    const wrongHost = matchRoute(snapshot.routeIndex, {
      host: 'other.example.com',
      method: 'GET',
      canonicalPath: '/orders/42',
    });
    expect(wrongHost.kind).toBe('not_found');
  });

  it('lets explicit priority override match type rank', () => {
    const cfg = makeBaseConfig();
    cfg.routes.push({
      id: 'orders-high-priority-wildcard',
      name: 'High priority wildcard',
      enabled: true,
      methods: ['GET'],
      host: 'api.example.com',
      matchType: 'wildcard',
      pathPattern: '/orders/*',
      priority: 999,
      upstreamId: 'users',
    });
    const snapshot = buildCompiledSnapshot(cfg);
    const match = matchRoute(snapshot.routeIndex, {
      host: 'api.example.com',
      method: 'GET',
      canonicalPath: '/orders/summary',
    });
    expect(match.kind).toBe('matched');
    if (match.kind === 'matched') {
      expect(match.route.id).toBe('orders-high-priority-wildcard');
    }
  });

  it('rejects route conflicts, duplicate IDs, and missing/disabled upstreams', () => {
    const conflict = makeBaseConfig();
    conflict.routes.push({
      id: 'orders-param-dup',
      name: 'Conflicting param route',
      enabled: true,
      methods: ['GET'],
      host: 'api.example.com',
      matchType: 'param',
      pathPattern: '/orders/:id',
      priority: 100,
      upstreamId: 'orders',
    });
    expect(() => buildCompiledSnapshot(conflict)).toThrow(ConfigurationError);

    const missingUp = makeBaseConfig();
    missingUp.routes[0].upstreamId = 'nonexistent';
    expect(() => buildCompiledSnapshot(missingUp)).toThrow(ConfigurationError);

    const disabledUp = makeBaseConfig();
    disabledUp.routes[0].upstreamId = 'disabled-up';
    expect(() => buildCompiledSnapshot(disabledUp)).toThrow(ConfigurationError);
  });

  it('applies safe path rewrites and rejects rewrites introducing traversal', () => {
    expect(applyPathRewrite('/api/v1/orders/42', { stripPrefix: '/api/v1' })).toBe('/orders/42');
    expect(
      applyPathRewrite('/api/orders/42', { stripPrefix: '/api', replacePrefix: '/internal' }),
    ).toBe('/internal/orders/42');
    expect(applyPathRewrite('/orders/42', { replacePrefix: '/bad/../path' })).toBeNull();
  });

  it('keeps snapshots immutable and preserves the previous valid snapshot on failed replace', () => {
    const manager = new SnapshotManager();
    const first = manager.replace(makeBaseConfig());
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.routeIndex)).toBe(true);

    expect(() => manager.replace({ version: 'broken', upstreams: 'nope' })).toThrow(
      ConfigurationError,
    );
    expect(manager.getCurrent()).toBe(first);
  });
});
