import { describe, expect, it, vi } from 'vitest';
import { generateKeyPair } from 'jose';
import { verifyReplicaEd25519Jwt } from '@gateforge/authentication';
import { computeCanonicalDigest } from '@gateforge/contracts';
import { SnapshotManager } from '@gateforge/routing';
import {
  CONFIG_ACTIVATION_CHANNEL,
  CREDENTIAL_INVALIDATION_CHANNEL,
  createConfigurationSynchronizer,
} from '../src/sync/config-synchronizer.js';

function makeConfig(version = '1.0.0') {
  return {
    version,
    defaults: {
      requestTimeoutMs: 5000,
      connectTimeoutMs: 2000,
      maxBodyBytes: 1_048_576,
      allowedUpstreamOrigins: ['http://orders:4002'],
      trustProxyHeaders: false,
    },
    upstreams: [
      {
        id: 'orders-pool',
        baseUrl: 'http://orders:4002',
        enabled: true,
        timeoutMs: 5000,
        connectTimeoutMs: 2000,
        maxConnections: 16,
        keepAliveTimeoutMs: 30000,
      },
    ],
    routes: [
      {
        id: 'orders-get',
        name: 'Orders',
        enabled: true,
        methods: ['GET'],
        host: 'api.gateforge.local',
        matchType: 'exact',
        pathPattern: '/api/orders',
        priority: 100,
        upstreamId: 'orders-pool',
      },
    ],
  };
}

describe('Phase 8 Gateway ConfigurationSynchronizer', () => {
  it('verifies digest, swaps snapshot atomically, ignores duplicate/stale epochs, and blocks tampered payloads', async () => {
    const v1 = makeConfig('1.0.0');
    const v1Digest = computeCanonicalDigest(v1);
    const snapshotManager = new SnapshotManager();
    const sendAck = vi.fn(async () => ({}));
    let desired = {
      configurationVersionId: 'ver-1',
      configurationDigest: v1Digest,
      activationEpoch: 1,
      activationId: 'act-1',
    };
    let versionPayload = v1;

    const sync = createConfigurationSynchronizer({
      replicaId: 'gw-1',
      tenantId: 'tenant-a',
      snapshotManager,
      fetchDesired: async () => desired,
      fetchVersion: async () => ({ id: 'ver-1', digest: v1Digest, payload: versionPayload }),
      sendAck,
    });

    // Apply epoch 1
    const first = await sync.reconcile();
    expect(first).toEqual({ action: 'APPLIED', epoch: 1, digest: v1Digest });
    expect(snapshotManager.getCurrent()?.version).toBe('1.0.0');
    expect(sendAck).toHaveBeenCalledWith(expect.objectContaining({ status: 'APPLIED', epoch: 1 }));

    // Duplicate/stale epoch notification is a no-op
    await sync.handleNotification(
      CONFIG_ACTIVATION_CHANNEL,
      JSON.stringify({ tenantId: 'tenant-a', epoch: 1 }),
    );
    expect(sendAck).toHaveBeenCalledTimes(1);

    // Tampered payload rejected without overwriting valid epoch 1 snapshot
    const tampered = makeConfig('9.9.9');
    desired = {
      configurationVersionId: 'ver-2',
      configurationDigest: v1Digest, // mismatch against tampered!
      activationEpoch: 2,
      activationId: 'act-2',
    };
    versionPayload = tampered;
    const failed = await sync.reconcile();
    expect(failed.action).toBe('FAILED');
    expect(snapshotManager.getCurrent()?.version).toBe('1.0.0');
    expect(sendAck).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'FAILED', errorCode: 'DIGEST_MISMATCH' }),
    );
  });

  it('invalidates API keys monotonically so stale cache entries cannot repopulate', async () => {
    const onInvalidated = vi.fn();
    const sync = createConfigurationSynchronizer({
      replicaId: 'gw-1',
      tenantId: 'tenant-a',
      snapshotManager: new SnapshotManager(),
      fetchDesired: async () => null,
      fetchVersion: async () => null,
      sendAck: async () => ({}),
      onCredentialInvalidated: onInvalidated,
    });

    await sync.handleNotification(
      CREDENTIAL_INVALIDATION_CHANNEL,
      JSON.stringify({ tenantId: 'tenant-a', apiKeyId: 'key_123', revision: 5000 }),
    );
    // Older revision ignored
    await sync.handleNotification(
      CREDENTIAL_INVALIDATION_CHANNEL,
      JSON.stringify({ tenantId: 'tenant-a', apiKeyId: 'key_123', revision: 4000 }),
    );
    expect(onInvalidated).toHaveBeenCalledTimes(1);
    expect(sync.isKeyInvalidated('key_123', 4500)).toBe(true);
    expect(sync.isKeyInvalidated('key_123', 6000)).toBe(false);
  });

  it('signs short-lived Ed25519 Authorization headers for its own replica identity', async () => {
    const gw1 = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
    const sync = createConfigurationSynchronizer({
      replicaId: 'gateway-1',
      tenantId: 'tenant-a',
      deploymentGroup: 'local',
      replicaPrivateKey: gw1.privateKey,
      snapshotManager: new SnapshotManager(),
      fetchDesired: async () => null,
      fetchVersion: async () => null,
      sendAck: async () => ({}),
    });

    const headers = await sync.getAuthHeaders();
    expect(headers.authorization?.startsWith('Bearer ')).toBe(true);
    const token = headers.authorization.slice('Bearer '.length);
    const verified = await verifyReplicaEd25519Jwt({
      token,
      publicKeysByReplicaId: { 'gateway-1': gw1.publicKey },
      expectedReplicaId: 'gateway-1',
    });
    expect(verified).toEqual({ replicaId: 'gateway-1', deploymentGroup: 'local' });
  });
});
