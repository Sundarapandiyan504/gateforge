import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createApiKeyService,
  createInMemoryApiKeyStore,
  signInternalServiceJwt,
  verifyInternalServiceJwt,
} from '@gateforge/authentication';
import { createLogger } from '@gateforge/observability';
import { validateUpstreamDestination } from '@gateforge/proxy';
import { canonicalizeRequestTarget } from '@gateforge/routing';
import { createControlApiApp } from '../../apps/control-api/src/app.js';
import { createDatabaseAdminAuthenticator } from '../../apps/control-api/src/admin-jwt-auth.js';
import { loadControlApiConfig } from '../../apps/control-api/src/config.js';
import { createInMemoryControlPlaneStore } from '../../apps/control-api/src/store.js';

describe('Phase 10 Security Regression Suite', () => {
  /** @type {Array<{ close: () => Promise<unknown> }>} */
  const apps = [];

  afterEach(async () => {
    while (apps.length > 0) {
      await apps.pop()?.close();
    }
  });

  it('sets strict HTTP security headers on control-api and fails closed on public/internal endpoints', async () => {
    const store = createInMemoryControlPlaneStore();
    const { app } = createControlApiApp({
      config: loadControlApiConfig({}),
      logger: createLogger({ service: 'control-api', instanceId: 'sec-test', level: 'silent' }),
      database: {
        checkHealth: async () => ({ status: 'ok', latencyMs: 1 }),
        close: async () => {},
      },
      redis: {
        checkHealth: async () => ({ status: 'ok', latencyMs: 1 }),
        close: async () => {},
      },
      controlPlane: {
        store,
        apiKeyService: createApiKeyService({
          hmacSecret: 'security-regression-hmac-secret-32b',
          store: createInMemoryApiKeyStore(),
        }),
        internalServiceToken: 'internal-secret-token-value-1234',
        authenticateAdmin: async () => null,
      },
    });
    apps.push(app);

    const live = await app.inject({ method: 'GET', url: '/health/live' });
    expect(live.headers['x-content-type-options']).toBe('nosniff');
    expect(live.headers['x-frame-options']).toBe('DENY');
    expect(live.headers['referrer-policy']).toBe('no-referrer');
    expect(live.headers['cache-control']).toBe('no-store');

    // Spoofed identity headers must NOT grant access
    const spoofed = await app.inject({
      method: 'GET',
      url: '/v1/tenants',
      headers: {
        'x-gateforge-principal': 'adm-super',
        'x-gateforge-tenant-id': 'tenant-a',
        'x-gateforge-roles': 'SUPER_ADMIN',
      },
    });
    expect(spoofed.statusCode).toBe(401);
  });

  it('derives admin roles strictly from database records and blocks suspended admins', async () => {
    const makeFakeDb = (/** @type {'ACTIVE' | 'SUSPENDED'} */ status) =>
      /** @type {import('@gateforge/database').GateForgeKysely} */ (
        /** @type {unknown} */ ({
          selectFrom: (/** @type {string} */ table) => ({
            selectAll: () => ({
              where: () => ({
                executeTakeFirst: async () =>
                  table === 'administrators'
                    ? { id: 'adm-1', status, is_super_admin: false }
                    : null,
                execute: async () =>
                  table === 'tenant_memberships' ? [{ tenant_id: 'tenant-a', role: 'VIEWER' }] : [],
              }),
            }),
          }),
        })
      );

    const jwtVerifier = {
      verifyToken: async () =>
        Object.freeze({
          authenticationType: /** @type {'JWT'} */ ('JWT'),
          principalId: 'adm-1',
          userId: 'adm-1',
          tenantId: 'tenant-a',
          credentialId: 'jwt-1',
          // Spoofed SUPER_ADMIN role in JWT must be ignored in favor of DB VIEWER role.
          roles: Object.freeze(['SUPER_ADMIN']),
          scopes: Object.freeze([]),
          authenticatedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        }),
    };

    const authActive = createDatabaseAdminAuthenticator({
      db: makeFakeDb('ACTIVE'),
      jwtVerifier,
    });
    const identity = await authActive({ headers: { authorization: 'Bearer valid.jwt.token' } });
    expect(identity?.isSuperAdmin).toBe(false);
    expect(identity?.tenantRoles).toEqual({ 'tenant-a': 'VIEWER' });

    const authSuspended = createDatabaseAdminAuthenticator({
      db: makeFakeDb('SUSPENDED'),
      jwtVerifier,
    });
    expect(
      await authSuspended({ headers: { authorization: 'Bearer valid.jwt.token' } }),
    ).toBeNull();
  });

  it('redacts sensitive secrets from Pino structured logs', () => {
    const chunks = /** @type {string[]} */ ([]);
    const dest = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(chunk.toString());
        cb();
      },
    });
    const logger = createLogger({
      service: 'sec-test',
      instanceId: 'sec-1',
      level: 'info',
      destination: dest,
    });
    logger.info(
      {
        authorization: 'Bearer top-secret-jwt',
        apiKey: 'gf_live_secret_value',
        password: 'db-password-value',
        PGPASSWORD: 'pg-password-value',
        REDIS_PASSWORD: 'redis-password-value',
      },
      'test redaction',
    );
    const out = chunks.join('');
    expect(out).not.toContain('top-secret-jwt');
    expect(out).not.toContain('gf_live_secret_value');
    expect(out).not.toContain('db-password-value');
    expect(out).not.toContain('pg-password-value');
    expect(out).not.toContain('redis-password-value');
    expect(out).toContain('[REDACTED]');
  });

  it('blocks SSRF targets (loopback, metadata, IPv4-mapped IPv6, embedded creds)', () => {
    const defaults = {
      requestTimeoutMs: 5000,
      connectTimeoutMs: 2000,
      maxBodyBytes: 1_048_576,
      allowedUpstreamOrigins: [],
      trustProxyHeaders: false,
    };
    const makeUpstream = (/** @type {string} */ baseUrl) => ({
      id: 'u-test',
      baseUrl,
      enabled: true,
      timeoutMs: 5000,
      connectTimeoutMs: 2000,
      maxConnections: 16,
      keepAliveTimeoutMs: 30000,
    });

    expect(() =>
      validateUpstreamDestination(makeUpstream('http://127.0.0.1:8080'), defaults),
    ).toThrow();
    expect(() =>
      validateUpstreamDestination(
        makeUpstream('http://169.254.169.254/latest/meta-data'),
        defaults,
      ),
    ).toThrow();
    expect(() =>
      validateUpstreamDestination(makeUpstream('http://[::ffff:169.254.169.254]/'), defaults),
    ).toThrow();
    expect(() =>
      validateUpstreamDestination(makeUpstream('http://user:pass@example.com'), defaults),
    ).toThrow();
  });

  it('enforces scoped internal service JWTs and rejects cross-replica spoofing (GF-SEC-005)', async () => {
    const secret = 'internal-service-jwt-signing-secret-32b';
    const token = await signInternalServiceJwt({
      secret,
      replicaId: 'gateway-1',
      deploymentGroup: 'prod-us',
      ttlSeconds: 60,
    });
    const ok = await verifyInternalServiceJwt({
      secret,
      token,
      expectedReplicaId: 'gateway-1',
    });
    expect(ok).toEqual({ replicaId: 'gateway-1', deploymentGroup: 'prod-us' });

    await expect(
      verifyInternalServiceJwt({ secret, token, expectedReplicaId: 'gateway-2' }),
    ).rejects.toThrow('cannot act on behalf of');
    await expect(
      verifyInternalServiceJwt({ secret: 'wrong-secret-key-value-32b', token }),
    ).rejects.toThrow('Invalid or expired');
  });

  it('rejects malformed, encoded-traversal, null-byte, and control-char paths', () => {
    expect(canonicalizeRequestTarget('/api/%2e%2e/admin').ok).toBe(false);
    expect(canonicalizeRequestTarget('/api/foo%2fbar').ok).toBe(false);
    expect(canonicalizeRequestTarget('/api/%ZZ').ok).toBe(false);
    expect(canonicalizeRequestTarget('/api/foo\x00bar').ok).toBe(false);
    expect(canonicalizeRequestTarget('/api/foo\\bar').ok).toBe(false);
  });
});
