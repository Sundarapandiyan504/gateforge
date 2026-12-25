import { readFile } from 'node:fs/promises';
import { createLogger } from '@gateforge/observability';
import { UpstreamPoolRegistry, validateUpstreamDestination } from '@gateforge/proxy';
import { createRedisManager } from '@gateforge/redis';
import { SnapshotManager } from '@gateforge/routing';
import { createGatewayApp } from './app.js';
import { loadGatewayConfig } from './config.js';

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
