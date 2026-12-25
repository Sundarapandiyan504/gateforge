import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { generateKeyPair } from 'jose';
import {
  createApiKeyService,
  createInMemoryApiKeyStore,
  signInternalServiceJwt,
  signReplicaEd25519Jwt,
  verifyInternalServiceJwt,
  verifyReplicaEd25519Jwt,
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

  it('enforces cryptographic per-replica Ed25519 signing-key isolation', async () => {
    const gw1 = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
    const gw2 = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
    const publicKeysByReplicaId = {
      'gateway-1': gw1.publicKey,
      'gateway-2': gw2.publicKey,
    };

    const validGw1 = await signReplicaEd25519Jwt({
      privateKey: gw1.privateKey,
      replicaId: 'gateway-1',
      deploymentGroup: 'prod',
      ttlSeconds: 60,
    });
    expect(
      await verifyReplicaEd25519Jwt({
        token: validGw1,
        publicKeysByReplicaId,
        expectedReplicaId: 'gateway-1',
      }),
    ).toEqual({ replicaId: 'gateway-1', deploymentGroup: 'prod' });

    // gateway-1 tries to forge sub='gateway-2' with gateway-1's private key -> signature mismatch!
    const forgedGw2 = await signReplicaEd25519Jwt({
      privateKey: gw1.privateKey,
      replicaId: 'gateway-2',
      deploymentGroup: 'prod',
      ttlSeconds: 60,
    });
    await expect(
      verifyReplicaEd25519Jwt({
        token: forgedGw2,
        publicKeysByReplicaId,
        expectedReplicaId: 'gateway-2',
      }),
    ).rejects.toThrow('Invalid or expired internal service Ed25519 JWT');

    // gateway-2 presents its own valid token for gateway-1 endpoint -> 403 forbidden!
    const validGw2 = await signReplicaEd25519Jwt({
      privateKey: gw2.privateKey,
      replicaId: 'gateway-2',
      deploymentGroup: 'prod',
      ttlSeconds: 60,
    });
    await expect(
      verifyReplicaEd25519Jwt({
        token: validGw2,
        publicKeysByReplicaId,
        expectedReplicaId: 'gateway-1',
      }),
    ).rejects.toThrow('cannot act on behalf of');

    // Expired Ed25519 token rejected
    const expiredGw1 = await signReplicaEd25519Jwt({
      privateKey: gw1.privateKey,
      replicaId: 'gateway-1',
      ttlSeconds: -10,
    });
    await expect(
      verifyReplicaEd25519Jwt({ token: expiredGw1, publicKeysByReplicaId }),
    ).rejects.toThrow('Invalid or expired internal service Ed25519 JWT');
  });

  it('verifies Ed25519 replica auth over HTTP and disables shared HS256 in production', async () => {
    const gw1 = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
    const gw2 = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
    const registered = /** @type {string[]} */ ([]);
    const activationStore =
      /** @type {ReturnType<typeof import('../../apps/control-api/src/modules/activation-store.js').createPostgresActivationStore>} */ (
        /** @type {unknown} */ ({
          registerReplica: async (/** @type {{ replicaId: string }} */ body) => {
            registered.push(body.replicaId);
            return { ...body, status: 'READY' };
          },
        })
      );

    const { app } = createControlApiApp({
      config: loadControlApiConfig({}),
      logger: createLogger({ service: 'control-api', instanceId: 'ed-http', level: 'silent' }),
      database: {
        checkHealth: async () => ({ status: 'ok', latencyMs: 1 }),
        close: async () => {},
      },
      redis: {
        checkHealth: async () => ({ status: 'ok', latencyMs: 1 }),
        close: async () => {},
      },
      controlPlane: {
        store: createInMemoryControlPlaneStore(),
        activationStore,
        internalServiceToken: 'legacy-shared-secret-value-123456',
        replicaPublicKeys: {
          'gateway-1': gw1.publicKey,
          'gateway-2': gw2.publicKey,
        },
        apiKeyService: createApiKeyService({
          hmacSecret: 'security-regression-hmac-secret-32b',
          store: createInMemoryApiKeyStore(),
        }),
        authenticateAdmin: async () => null,
      },
    });
    apps.push(app);

    // Valid gateway-1 Ed25519 JWT succeeds (201)
    const validGw1 = await signReplicaEd25519Jwt({
      privateKey: gw1.privateKey,
      replicaId: 'gateway-1',
      deploymentGroup: 'prod',
      ttlSeconds: 60,
    });
    const okRes = await app.inject({
      method: 'POST',
      url: '/internal/v1/replicas/register',
      headers: { authorization: `Bearer ${validGw1}` },
      payload: {
        replicaId: 'gateway-1',
        instanceSessionId: 'gw1-sess-1',
        deploymentGroup: 'prod',
      },
    });
    expect(okRes.statusCode).toBe(201);
    expect(registered).toEqual(['gateway-1']);

    // gateway-1 forging sub='gateway-2' fails signature check (401)
    const forgedGw2 = await signReplicaEd25519Jwt({
      privateKey: gw1.privateKey,
      replicaId: 'gateway-2',
      deploymentGroup: 'prod',
      ttlSeconds: 60,
    });
    const forgeRes = await app.inject({
      method: 'POST',
      url: '/internal/v1/replicas/register',
      headers: { authorization: `Bearer ${forgedGw2}` },
      payload: {
        replicaId: 'gateway-2',
        instanceSessionId: 'gw2-sess-fake',
        deploymentGroup: 'prod',
      },
    });
    expect(forgeRes.statusCode).toBe(401);

    // Valid gateway-2 token trying to register as gateway-1 fails identity binding (403)
    const validGw2 = await signReplicaEd25519Jwt({
      privateKey: gw2.privateKey,
      replicaId: 'gateway-2',
      deploymentGroup: 'prod',
      ttlSeconds: 60,
    });
    const crossRes = await app.inject({
      method: 'POST',
      url: '/internal/v1/replicas/register',
      headers: { authorization: `Bearer ${validGw2}` },
      payload: {
        replicaId: 'gateway-1',
        instanceSessionId: 'gw1-sess-hijack',
        deploymentGroup: 'prod',
      },
    });
    expect(crossRes.statusCode).toBe(403);

    // Shared HS256 JWT rejected when Ed25519 keys are active (401)
    const hs256Token = await signInternalServiceJwt({
      secret: 'legacy-shared-secret-value-123456',
      replicaId: 'gateway-1',
      ttlSeconds: 60,
    });
    const hsRes = await app.inject({
      method: 'POST',
      url: '/internal/v1/replicas/register',
      headers: { authorization: `Bearer ${hs256Token}` },
      payload: { replicaId: 'gateway-1', instanceSessionId: 'gw1-hs256' },
    });
    expect(hsRes.statusCode).toBe(401);

    // Production mode rejects shared x-gateforge-internal-token AND HS256 even without public keys
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const { app: prodApp } = createControlApiApp({
        config: loadControlApiConfig({ NODE_ENV: 'production' }),
        logger: createLogger({ service: 'control-api', instanceId: 'prod-no-hs', level: 'silent' }),
        database: {
          checkHealth: async () => ({ status: 'ok', latencyMs: 1 }),
          close: async () => {},
        },
        redis: {
          checkHealth: async () => ({ status: 'ok', latencyMs: 1 }),
          close: async () => {},
        },
        controlPlane: {
          store: createInMemoryControlPlaneStore(),
          activationStore,
          internalServiceToken: 'legacy-shared-secret-value-123456',
          apiKeyService: createApiKeyService({
            hmacSecret: 'security-regression-hmac-secret-32b',
            store: createInMemoryApiKeyStore(),
          }),
          authenticateAdmin: async () => null,
        },
      });
      apps.push(prodApp);

      const prodHs = await prodApp.inject({
        method: 'POST',
        url: '/internal/v1/replicas/register',
        headers: { authorization: `Bearer ${hs256Token}` },
        payload: { replicaId: 'gateway-1', instanceSessionId: 'gw1-hs-prod' },
      });
      expect(prodHs.statusCode).toBe(401);

      const prodHeader = await prodApp.inject({
        method: 'POST',
        url: '/internal/v1/replicas/register',
        headers: { 'x-gateforge-internal-token': 'legacy-shared-secret-value-123456' },
        payload: { replicaId: 'gateway-1', instanceSessionId: 'gw1-hdr-prod' },
      });
      expect(prodHeader.statusCode).toBe(401);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('rejects malformed, encoded-traversal, null-byte, and control-char paths', () => {
    expect(canonicalizeRequestTarget('/api/%2e%2e/admin').ok).toBe(false);
    expect(canonicalizeRequestTarget('/api/foo%2fbar').ok).toBe(false);
    expect(canonicalizeRequestTarget('/api/%ZZ').ok).toBe(false);
    expect(canonicalizeRequestTarget('/api/foo\x00bar').ok).toBe(false);
    expect(canonicalizeRequestTarget('/api/foo\\bar').ok).toBe(false);
  });
});
