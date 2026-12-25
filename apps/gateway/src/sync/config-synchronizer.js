import { randomUUID } from 'node:crypto';
import { signReplicaEd25519Jwt } from '@gateforge/authentication';
import { computeCanonicalDigest } from '@gateforge/contracts';

export const CONFIG_ACTIVATION_CHANNEL = 'gateforge:config:activation';
export const CREDENTIAL_INVALIDATION_CHANNEL = 'gateforge:credentials:invalidate';

/**
 * Gateway replica configuration synchronizer & monotonic credential invalidation handler.
 * Notifications from Redis Pub/Sub are treated strictly as hints; authoritative state
 * is always fetched from the control plane and digest-verified before atomic swap.
 * @param {object} options
 * @param {string} options.replicaId
 * @param {string} options.tenantId
 * @param {import('@gateforge/routing').SnapshotManager} options.snapshotManager
 * @param {() => Promise<{ configurationVersionId: string, configurationDigest: string, activationEpoch: number, activationId: string } | null>} options.fetchDesired
 * @param {(versionId: string) => Promise<{ id: string, digest: string, payload: unknown } | null>} options.fetchVersion
 * @param {(ack: { activationId: string, replicaId: string, instanceSessionId: string, epoch: number, digest: string, status: 'APPLIED' | 'FAILED' | 'STALE', errorCode?: string | null }) => Promise<unknown>} options.sendAck
 * @param {(apiKeyId: string, revision: number) => void} [options.onCredentialInvalidated]
 * @param {CryptoKey | import('jose').KeyObject} [options.replicaPrivateKey]
 * @param {string} [options.deploymentGroup]
 * @param {number} [options.tokenTtlSeconds]
 * @param {number} [options.maxStalenessMs]
 * @param {import('@gateforge/observability').Logger} [options.logger]
 */
export function createConfigurationSynchronizer({
  replicaId,
  tenantId,
  snapshotManager,
  fetchDesired,
  fetchVersion,
  sendAck,
  onCredentialInvalidated,
  replicaPrivateKey,
  deploymentGroup = 'default',
  tokenTtlSeconds = 60,
  maxStalenessMs = 60_000,
  logger,
}) {
  const instanceSessionId = `${replicaId}-${randomUUID().slice(0, 8)}`;

  /**
   * Build signed Authorization header using this replica's Ed25519 private key.
   * @returns {Promise<Record<string, string>>}
   */
  async function getAuthHeaders() {
    if (!replicaPrivateKey) {
      return {};
    }
    const token = await signReplicaEd25519Jwt({
      privateKey: replicaPrivateKey,
      replicaId,
      deploymentGroup,
      ttlSeconds: tokenTtlSeconds,
    });
    return { authorization: `Bearer ${token}` };
  }
  let appliedEpoch = 0;
  /** @type {string | null} */
  let appliedDigest = null;
  let lastReconciledAtMs = 0;
  /** @type {Map<string, number>} */
  const invalidatedRevisions = new Map();

  /**
   * Reconcile against the authoritative desired configuration.
   * Safe to invoke on startup, on Pub/Sub hint, or on periodic timer.
   * @returns {Promise<{ action: 'APPLIED' | 'NOOP' | 'MISSING' | 'FAILED', epoch: number, digest: string | null }>}
   */
  async function reconcile() {
    const desired = await fetchDesired();
    if (!desired) {
      return { action: 'MISSING', epoch: appliedEpoch, digest: appliedDigest };
    }
    lastReconciledAtMs = Date.now();

    // Ignore stale or already-applied epochs monotonically.
    if (desired.activationEpoch <= appliedEpoch) {
      return { action: 'NOOP', epoch: appliedEpoch, digest: appliedDigest };
    }

    const version = await fetchVersion(desired.configurationVersionId);
    if (!version) {
      await sendAck({
        activationId: desired.activationId,
        replicaId,
        instanceSessionId,
        epoch: desired.activationEpoch,
        digest: desired.configurationDigest,
        status: 'FAILED',
        errorCode: 'VERSION_NOT_FOUND',
      });
      return { action: 'FAILED', epoch: appliedEpoch, digest: appliedDigest };
    }

    const computedDigest = computeCanonicalDigest(version.payload);
    if (computedDigest !== desired.configurationDigest.trim()) {
      await sendAck({
        activationId: desired.activationId,
        replicaId,
        instanceSessionId,
        epoch: desired.activationEpoch,
        digest: computedDigest,
        status: 'FAILED',
        errorCode: 'DIGEST_MISMATCH',
      });
      return { action: 'FAILED', epoch: appliedEpoch, digest: appliedDigest };
    }

    try {
      // Atomic snapshot replacement; leaves previous snapshot intact on compile failure.
      snapshotManager.replace(version.payload);
      appliedEpoch = desired.activationEpoch;
      appliedDigest = desired.configurationDigest.trim();
      await sendAck({
        activationId: desired.activationId,
        replicaId,
        instanceSessionId,
        epoch: appliedEpoch,
        digest: appliedDigest,
        status: 'APPLIED',
      });
      logger?.info(
        { replicaId, epoch: appliedEpoch, digest: appliedDigest.slice(0, 16) },
        'applied authoritative gateway snapshot',
      );
      return { action: 'APPLIED', epoch: appliedEpoch, digest: appliedDigest };
    } catch (err) {
      await sendAck({
        activationId: desired.activationId,
        replicaId,
        instanceSessionId,
        epoch: desired.activationEpoch,
        digest: desired.configurationDigest,
        status: 'FAILED',
        errorCode: 'SNAPSHOT_COMPILE_FAILED',
      });
      logger?.error({ err, replicaId, epoch: desired.activationEpoch }, 'snapshot compile failed');
      return { action: 'FAILED', epoch: appliedEpoch, digest: appliedDigest };
    }
  }

  /**
   * Handle an incoming Redis Pub/Sub hint message safely.
   * Never applies config directly from the notification payload.
   * @param {string} channel
   * @param {string} rawMessage
   */
  async function handleNotification(channel, rawMessage) {
    /** @type {Record<string, unknown>} */
    let payload;
    try {
      const parsed = JSON.parse(rawMessage);
      if (!parsed || typeof parsed !== 'object') {
        return;
      }
      payload = /** @type {Record<string, unknown>} */ (parsed);
    } catch {
      return;
    }

    if (payload.tenantId !== tenantId) {
      return;
    }

    if (channel === CONFIG_ACTIVATION_CHANNEL) {
      const hintEpoch = Number(payload.epoch);
      if (!Number.isInteger(hintEpoch) || hintEpoch <= appliedEpoch) {
        return;
      }
      await reconcile();
      return;
    }

    if (channel === CREDENTIAL_INVALIDATION_CHANNEL) {
      const apiKeyId = typeof payload.apiKeyId === 'string' ? payload.apiKeyId : '';
      const revision = Number(payload.revision);
      if (!apiKeyId || !Number.isFinite(revision)) {
        return;
      }
      const prev = invalidatedRevisions.get(apiKeyId) ?? 0;
      if (revision <= prev) {
        return;
      }
      invalidatedRevisions.set(apiKeyId, revision);
      onCredentialInvalidated?.(apiKeyId, revision);
    }
  }

  return {
    instanceSessionId,
    getAuthHeaders,
    reconcile,
    handleNotification,
    getState: () => ({
      replicaId,
      instanceSessionId,
      appliedEpoch,
      appliedDigest,
      lastReconciledAtMs,
      isStale: lastReconciledAtMs === 0 ? false : Date.now() - lastReconciledAtMs > maxStalenessMs,
    }),
    isKeyInvalidated: (/** @type {string} */ apiKeyId, /** @type {number} */ cachedAtMs) => {
      const rev = invalidatedRevisions.get(apiKeyId);
      return rev !== undefined && rev >= cachedAtMs;
    },
  };
}
