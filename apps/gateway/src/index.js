import { readFile } from 'node:fs/promises';
import { importEd25519PrivateKey } from '@gateforge/authentication';
import { createLogger } from '@gateforge/observability';
import { UpstreamPoolRegistry, validateUpstreamDestination } from '@gateforge/proxy';
import { createRedisManager } from '@gateforge/redis';
import { SnapshotManager } from '@gateforge/routing';
import { createGatewayApp } from './app.js';
import { loadGatewayConfig } from './config.js';
import { createConfigurationSynchronizer } from './sync/config-synchronizer.js';

async function main() {
  const config = loadGatewayConfig(process.env);
  const logger = createLogger({
    service: 'gateway',
    instanceId: config.GATEWAY_INSTANCE_ID,
    level: config.LOG_LEVEL,
    env: config.NODE_ENV,
  });

  const redis = createRedisManager({ config, logger });
  const snapshotManager = new SnapshotManager({ validateUpstream: validateUpstreamDestination });
  const upstreamRegistry = new UpstreamPoolRegistry();

  if (config.GATEWAY_CONFIG_PATH) {
    const rawJson = await readFile(config.GATEWAY_CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(rawJson);
    const snapshot = snapshotManager.replace(parsed);
    logger.info(
      {
        version: snapshot.version,
        digest: snapshot.digest.slice(0, 16),
        routes: snapshot.routeIndex.allRoutes.length,
        upstreams: snapshot.upstreamsById.size,
      },
      'loaded gateway routing snapshot',
    );
  }

  const { app, shutdown } = createGatewayApp({
    config,
    logger,
    redis,
    snapshotManager,
    upstreamRegistry,
  });

  const handleSignal = (/** @type {string} */ signal) => {
    logger.info({ signal }, 'received termination signal');
    shutdown()
      .then(() => {
        process.exit(0);
      })
      .catch((err) => {
        logger.error({ err }, 'error during gateway shutdown');
        process.exit(1);
      });
  };

  process.once('SIGTERM', () => handleSignal('SIGTERM'));
  process.once('SIGINT', () => handleSignal('SIGINT'));

  await app.listen({
    host: config.GATEWAY_HOST,
    port: config.GATEWAY_PORT,
  });

  const controlApiUrl = process.env.CONTROL_API_URL ?? '';
  const privateKeyFile = process.env.GATEWAY_REPLICA_PRIVATE_KEY_FILE ?? '';
  let privateKeyPem = process.env.GATEWAY_REPLICA_PRIVATE_KEY_PEM ?? '';
  if (!privateKeyPem && privateKeyFile) {
    privateKeyPem = await readFile(privateKeyFile, 'utf8');
  }

  if (controlApiUrl && privateKeyPem.trim()) {
    const replicaPrivateKey = await importEd25519PrivateKey(privateKeyPem);
    const tenantId = process.env.GATEWAY_TENANT_ID ?? 'default';
    const deploymentGroup = process.env.GATEWAY_DEPLOYMENT_GROUP ?? 'default';
    const baseUrl = controlApiUrl.replace(/\/$/, '');

    /** @type {ReturnType<typeof createConfigurationSynchronizer>} */
    const synchronizer = createConfigurationSynchronizer({
      replicaId: config.GATEWAY_INSTANCE_ID,
      tenantId,
      snapshotManager,
      replicaPrivateKey,
      deploymentGroup,
      logger,
      fetchDesired: async () => {
        const headers = await synchronizer.getAuthHeaders();
        const res = await fetch(
          `${baseUrl}/internal/v1/config/desired?tenantId=${encodeURIComponent(tenantId)}`,
          { headers },
        );
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`fetchDesired failed: HTTP ${res.status}`);
        return /** @type {{ configurationVersionId: string, configurationDigest: string, activationEpoch: number, activationId: string }} */ (
          await res.json()
        );
      },
      fetchVersion: async (versionId) => {
        const headers = await synchronizer.getAuthHeaders();
        const res = await fetch(
          `${baseUrl}/internal/v1/config/versions/${encodeURIComponent(versionId)}`,
          { headers },
        );
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`fetchVersion failed: HTTP ${res.status}`);
        return /** @type {{ id: string, digest: string, payload: unknown }} */ (await res.json());
      },
      sendAck: async (ack) => {
        const headers = {
          'content-type': 'application/json',
          ...(await synchronizer.getAuthHeaders()),
        };
        const res = await fetch(`${baseUrl}/internal/v1/replicas/acknowledge`, {
          method: 'POST',
          headers,
          body: JSON.stringify(ack),
        });
        if (!res.ok) throw new Error(`sendAck failed: HTTP ${res.status}`);
        return res.json();
      },
    });

    try {
      const headers = {
        'content-type': 'application/json',
        ...(await synchronizer.getAuthHeaders()),
      };
      const regRes = await fetch(`${baseUrl}/internal/v1/replicas/register`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          replicaId: config.GATEWAY_INSTANCE_ID,
          instanceSessionId: synchronizer.instanceSessionId,
          deploymentGroup,
          gatewayVersion: '0.1.0-alpha',
          readinessStatus: 'READY',
        }),
      });
      if (regRes.ok) {
        logger.info(
          { replicaId: config.GATEWAY_INSTANCE_ID, deploymentGroup },
          'registered gateway replica with control-api via Ed25519 JWT',
        );
      } else {
        logger.warn(
          { statusCode: regRes.status, replicaId: config.GATEWAY_INSTANCE_ID },
          'control-api replica registration returned non-OK status',
        );
      }
    } catch (err) {
      logger.warn({ err }, 'control-api replica registration deferred');
    }
  }

  logger.info(
    {
      host: config.GATEWAY_HOST,
      port: config.GATEWAY_PORT,
      redis: redis.describeTarget(),
    },
    'gateway listening',
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'Gateway failed to start');
  process.exit(1);
});
