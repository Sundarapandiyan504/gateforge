import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { describe, expect, it } from 'vitest';
import { UnauthorizedError } from '@gateforge/contracts';
import {
  AuthMode,
  applyTrustedIdentityHeaders,
  authorizeRequest,
  createApiKeyService,
  createAuthContext,
  createInMemoryApiKeyStore,
  createJwtVerifier,
  extractBearerToken,
} from '../src/index.js';

/**
 * @param {string} kid
 */
async function makeRsKey(kid) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = kid;
  publicJwk.alg = 'RS256';
  publicJwk.use = 'sig';
  return { privateKey, publicJwk };
}

describe('@gateforge/authentication — JWT verifier', () => {
  it('verifies valid JWT, supports key rotation, and rejects bad tokens', async () => {
    const k1 = await makeRsKey('kid-1');
    const k2 = await makeRsKey('kid-2');
    const wrongKey = await makeRsKey('kid-1');
    const nowSec = Math.floor(Date.now() / 1000);

    const localKeySet = createLocalJWKSet({ keys: [k1.publicJwk, k2.publicJwk] });
    const verifier = createJwtVerifier({
      config: {
        issuer: 'https://issuer.test',
        audience: 'gateforge-api',
        allowedAlgorithms: ['RS256'],
        maxUnknownKidRefreshesPerMinute: 2,
      },
      localKeySet,
    });

    const sign = (
      /** @type {import('jose').CryptoKey} */ key,
      /** @type {Record<string, unknown>} */ claims = {},
      /** @type {Record<string, unknown>} */ header = { alg: 'RS256', kid: 'kid-1' },
    ) =>
      new SignJWT({
        sub: 'user-1',
        tenant_id: 'tenant-a',
        roles: ['support'],
        scopes: ['orders:read'],
        ...claims,
      })
        .setProtectedHeader(/** @type {import('jose').JWTHeaderParameters} */ (header))
        .setIssuer('https://issuer.test')
        .setAudience('gateforge-api')
        .setExpirationTime(nowSec + 300)
        .sign(key);

    // Valid token (kid-1) & rotated key (kid-2)
    const ctx1 = await verifier.verifyToken(await sign(k1.privateKey));
    expect(ctx1.authenticationType).toBe('JWT');
    expect(ctx1.tenantId).toBe('tenant-a');
    expect(ctx1.roles).toEqual(['support']);

    const ctx2 = await verifier.verifyToken(
      await sign(k2.privateKey, {}, { alg: 'RS256', kid: 'kid-2' }),
    );
    expect(ctx2.principalId).toBe('user-1');

    // Invalid signature
    await expect(verifier.verifyToken(await sign(wrongKey.privateKey))).rejects.toThrow(
      UnauthorizedError,
    );

    // Expired
    const expired = await new SignJWT({ sub: 'u', tenant_id: 't' })
      .setProtectedHeader({ alg: 'RS256', kid: 'kid-1' })
      .setIssuer('https://issuer.test')
      .setAudience('gateforge-api')
      .setExpirationTime(nowSec - 120)
      .sign(k1.privateKey);
    await expect(verifier.verifyToken(expired)).rejects.toThrow(UnauthorizedError);

    // Wrong issuer & audience
    const badIss = await new SignJWT({ sub: 'u', tenant_id: 't' })
      .setProtectedHeader({ alg: 'RS256', kid: 'kid-1' })
      .setIssuer('https://evil.test')
      .setAudience('gateforge-api')
      .setExpirationTime(nowSec + 300)
      .sign(k1.privateKey);
    await expect(verifier.verifyToken(badIss)).rejects.toThrow(UnauthorizedError);

    const badAud = await new SignJWT({ sub: 'u', tenant_id: 't' })
      .setProtectedHeader({ alg: 'RS256', kid: 'kid-1' })
      .setIssuer('https://issuer.test')
      .setAudience('other-api')
      .setExpirationTime(nowSec + 300)
      .sign(k1.privateKey);
    await expect(verifier.verifyToken(badAud)).rejects.toThrow(UnauthorizedError);

    // Token-supplied jku/jwk header rejected
    await expect(
      verifier.verifyToken(
        await sign(k1.privateKey, {}, { alg: 'RS256', kid: 'kid-1', jku: 'https://evil/jwks' }),
      ),
    ).rejects.toThrow(UnauthorizedError);

    // Unsigned / alg:none rejected
    const unsigned = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from('{"sub":"u","tenant_id":"t"}').toString('base64url')}.`;
    await expect(verifier.verifyToken(unsigned)).rejects.toThrow(UnauthorizedError);

    // Unsupported HS256 rejected
    const hsSecret = new TextEncoder().encode('super-secret-symmetric-key-32-bytes!');
    const hsToken = await new SignJWT({ sub: 'u', tenant_id: 't' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('https://issuer.test')
      .setAudience('gateforge-api')
      .setExpirationTime(nowSec + 300)
      .sign(hsSecret);
    await expect(verifier.verifyToken(hsToken)).rejects.toThrow(UnauthorizedError);

    // Missing required tenant_id claim rejected
    const missingTenant = await new SignJWT({ sub: 'u' })
      .setProtectedHeader({ alg: 'RS256', kid: 'kid-1' })
      .setIssuer('https://issuer.test')
      .setAudience('gateforge-api')
      .setExpirationTime(nowSec + 300)
      .sign(k1.privateKey);
    await expect(verifier.verifyToken(missingTenant)).rejects.toThrow(UnauthorizedError);

    // Unknown kid rate limit protection
    const unknownToken = await sign(k1.privateKey, {}, { alg: 'RS256', kid: 'unknown-kid-1' });
    await expect(verifier.verifyToken(unknownToken)).rejects.toThrow('signing key not found');
    await expect(verifier.verifyToken(unknownToken)).rejects.toThrow('signing key not found');
    await expect(verifier.verifyToken(unknownToken)).rejects.toThrow('Too many requests');

    // Malformed header extraction
    expect(extractBearerToken('Basic abc')).toBeNull();
    expect(extractBearerToken('Bearer a.b.c')).toBe('a.b.c');
    await expect(verifier.verifyToken('not-a-jwt')).rejects.toThrow(UnauthorizedError);
  });
});

describe('@gateforge/authentication — API keys', () => {
  it('supports create, verify, cache invalidation, expiration, revocation, rotation, and audit', async () => {
    let now = Date.parse('2026-12-25T10:00:00.000Z');
    /** @type {Array<{ action: string, keyId: string }>} */
    const auditEvents = [];

    const service = createApiKeyService({
      hmacSecret: 'local-test-hmac-pepper-secret-32b',
      store: createInMemoryApiKeyStore(),
      cacheTtlMs: 30_000,
      nowMs: () => now,
      onAuditEvent: (evt) => auditEvents.push({ action: evt.action, keyId: evt.keyId }),
    });

    const created = await service.createKey({
      tenantId: 'tenant-demo',
      principalId: 'svc-billing',
      roles: ['service'],
      scopes: ['orders:read'],
      expiresAt: '2026-12-25T11:00:00.000Z',
      actor: 'admin-1',
    });

    // Listing never returns secrets or hashes
    const listed = await service.listKeys('tenant-demo');
    expect(listed).toHaveLength(1);
    expect('keyHashHex' in listed[0]).toBe(false);
    expect('rawKey' in listed[0]).toBe(false);

    // Valid verification
    const ctx = await service.verifyKey(created.rawKey);
    expect(ctx.authenticationType).toBe('API_KEY');
    expect(ctx.tenantId).toBe('tenant-demo');
    expect(ctx.scopes).toEqual(['orders:read']);

    // Tampered secret fails
    const badKey = `${created.rawKey.slice(0, -4)}XXXX`;
    await expect(service.verifyKey(badKey)).rejects.toThrow(UnauthorizedError);

    // Rotation revokes old key and returns new valid key
    const rotated = await service.rotateKey(created.metadata.keyId, { actor: 'admin-1' });
    await expect(service.verifyKey(created.rawKey)).rejects.toThrow('revoked');
    const rotatedCtx = await service.verifyKey(rotated.rawKey);
    expect(rotatedCtx.credentialId).toBe(rotated.metadata.keyId);

    // Revoke explicitly
    await service.revokeKey(rotated.metadata.keyId, 'admin-1');
    await expect(service.verifyKey(rotated.rawKey)).rejects.toThrow('revoked');

    // Expiration check
    const expiring = await service.createKey({
      tenantId: 'tenant-demo',
      principalId: 'svc-temp',
      expiresAt: new Date(now + 1000).toISOString(),
    });
    now += 5000;
    await expect(service.verifyKey(expiring.rawKey)).rejects.toThrow('expired');

    expect(auditEvents.map((e) => e.action)).toEqual([
      'api_key.created',
      'api_key.created',
      'api_key.rotated',
      'api_key.revoked',
      'api_key.created',
    ]);
  });
});

describe('@gateforge/authentication — Authorization & trusted headers', () => {
  it('enforces default-deny, modes, roles, scopes, tenant isolation, and header allowlist', () => {
    const jwtCtx = createAuthContext({
      authenticationType: 'JWT',
      principalId: 'u-1',
      userId: 'u-1',
      tenantId: 'tenant-a',
      credentialId: 'jti-1',
      roles: ['support'],
      scopes: ['orders:read'],
      authenticatedAt: '2026-12-25T10:00:00.000Z',
      expiresAt: '2026-12-25T11:00:00.000Z',
    });

    // Default deny
    expect(authorizeRequest(undefined, jwtCtx).decision).toBe('DENY');

    // Public route
    expect(
      authorizeRequest(
        {
          mode: AuthMode.PUBLIC,
          requiredRoles: [],
          requiredScopes: [],
          allowedTenants: [],
          forwardedHeaders: [],
        },
        null,
      ).decision,
    ).toBe('ALLOW');

    // Missing creds -> 401
    /** @type {import('../src/index.js').RouteAuthPolicy} */
    const protectedPolicy = {
      mode: AuthMode.JWT,
      requiredRoles: ['admin', 'support'],
      requiredScopes: ['orders:read'],
      allowedTenants: ['tenant-a'],
      forwardedHeaders: ['x-gateforge-tenant-id', 'x-gateforge-principal'],
    };
    expect(authorizeRequest(protectedPolicy, null)).toEqual({
      decision: 'DENY',
      statusCode: 401,
      reason: 'AUTH_REQUIRED',
    });

    // Valid
    expect(authorizeRequest(protectedPolicy, jwtCtx).decision).toBe('ALLOW');

    // Wrong auth mode
    expect(
      authorizeRequest({ ...protectedPolicy, mode: AuthMode.API_KEY }, jwtCtx).statusCode,
    ).toBe(401);

    // Unauthorized role, scope, tenant -> 403
    expect(
      authorizeRequest({ ...protectedPolicy, requiredRoles: ['admin'] }, jwtCtx).statusCode,
    ).toBe(403);
    expect(
      authorizeRequest({ ...protectedPolicy, requiredScopes: ['orders:write'] }, jwtCtx).statusCode,
    ).toBe(403);
    expect(
      authorizeRequest({ ...protectedPolicy, allowedTenants: ['tenant-b'] }, jwtCtx).statusCode,
    ).toBe(403);

    // Header sanitization & allowlist injection
    const headers = applyTrustedIdentityHeaders(
      {
        'x-gateforge-tenant-id': 'spoofed',
        'x-gateforge-roles': 'admin',
        'x-gateforge-internal-bypass': '1',
        'x-client': 'keep',
      },
      jwtCtx,
      ['x-gateforge-tenant-id', 'x-gateforge-principal'],
    );
    expect(headers['x-gateforge-tenant-id']).toBe('tenant-a');
    expect(headers['x-gateforge-principal']).toBe('u-1');
    expect(headers['x-gateforge-roles']).toBeUndefined();
    expect(headers['x-gateforge-internal-bypass']).toBeUndefined();
    expect(headers['x-client']).toBe('keep');
  });
});
