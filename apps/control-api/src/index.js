import { readFile } from 'node:fs/promises';
import {
  createApiKeyService,
  createJwtVerifier,
  importEd25519PublicKey,
} from '@gateforge/authentication';
import { createDatabaseClient, createPostgresApiKeyStore } from '@gateforge/database';
import { createLogger } from '@gateforge/observability';
import { createRedisManager } from '@gateforge/redis';
import { createDatabaseAdminAuthenticator } from './admin-jwt-auth.js';
import { createControlApiApp } from './app.js';
import { loadControlApiConfig } from './config.js';
import { createPostgresActivationStore } from './modules/activation-store.js';
import { createPostgresPreviewStore } from './modules/preview-store.js';
import { createPostgresControlPlaneStore } from './postgres-store.js';

/**
 * Load trusted per-replica Ed25519 SPKI public keys from file or JSON env var.
 * @returns {Promise<Readonly<Record<string, CryptoKey | import('jose').KeyObject>>>}
 */
async function loadReplicaPublicKeys() {
  let raw = process.env.INTERNAL_REPLICA_PUBLIC_KEYS_JSON ?? '';
  if (!raw && process.env.INTERNAL_REPLICA_PUBLIC_KEYS_FILE) {
    raw = await readFile(process.env.INTERNAL_REPLICA_PUBLIC_KEYS_FILE, 'utf8');
  }
  if (!raw.trim()) {
    return Object.freeze({});
  }
  const parsed = /** @type {Record<string, unknown>} */ (JSON.parse(raw));
  /** @type {Record<string, CryptoKey | import('jose').KeyObject>} */
  const keys = {};
  for (const [replicaId, pem] of Object.entries(parsed)) {
    if (typeof pem !== 'string' || !pem.includes('BEGIN PUBLIC KEY')) {
      throw new Error(`Invalid Ed25519 public key PEM for replica "${replicaId}".`);
    }
    keys[replicaId] = await importEd25519PublicKey(pem);
  }
  return Object.freeze(keys);
}

async function main() {
  const config = loadControlApiConfig(process.env);
  const logger = createLogger({
    service: 'control-api',
    instanceId: config.CONTROL_API_INSTANCE_ID,
    level: config.LOG_LEVEL,
    env: config.NODE_ENV,
  });

  const database = createDatabaseClient({ config, logger });
  const redis = createRedisManager({ config, logger });
  const store = createPostgresControlPlaneStore(database.db);
  const previewStore = createPostgresPreviewStore(database.db);
  const activationStore = createPostgresActivationStore(database.db);
  const apiKeyHmacSecret = process.env.AUTH_API_KEY_HMAC_SECRET ?? '';
  const internalServiceToken = process.env.INTERNAL_SERVICE_TOKEN ?? '';
  const replicaPublicKeys = await loadReplicaPublicKeys();
  if (config.NODE_ENV === 'production') {
    if (apiKeyHmacSecret.length < 16 || Object.keys(replicaPublicKeys).length === 0) {
      throw new Error(
        'Production startup requires AUTH_API_KEY_HMAC_SECRET (>=16 chars) and trusted per-replica Ed25519 public keys.',
      );
    }
  }

  const adminIssuer = process.env.ADMIN_JWT_ISSUER ?? '';
  const adminAudience = process.env.ADMIN_JWT_AUDIENCE ?? '';
  const adminJwksUrl = process.env.ADMIN_JWKS_URL ?? '';
  const authenticateAdmin =
    adminIssuer && adminAudience && adminJwksUrl
      ? createDatabaseAdminAuthenticator({
          db: database.db,
          jwtVerifier: createJwtVerifier({
            config: {
              issuer: adminIssuer,
              audience: adminAudience,
              jwksUrl: adminJwksUrl,
              allowedAlgorithms: ['RS256', 'ES256'],
            },
          }),
        })
      : async () => null;

  const controlPlane =
    apiKeyHmacSecret.length >= 16 || Object.keys(replicaPublicKeys).length > 0
      ? {
          store,
          previewStore,
          activationStore,
          internalServiceToken,
          replicaPublicKeys,
          apiKeyService: createApiKeyService({
            hmacSecret:
              apiKeyHmacSecret.length >= 16
                ? apiKeyHmacSecret
                : 'dev-unconfigured-hmac-placeholder',
            store: createPostgresApiKeyStore(database.db),
          }),
          authenticateAdmin,
        }
      : undefined;

  const { app, shutdown } = createControlApiApp({
    config,
    logger,
    database,
    redis,
    controlPlane,
  });

  const handleSignal = (/** @type {string} */ signal) => {
    logger.info({ signal }, 'received termination signal');
    shutdown()
      .then(() => {
        process.exit(0);
      })
      .catch((err) => {
        logger.error({ err }, 'error during control-api shutdown');
        process.exit(1);
      });
  };

  process.once('SIGTERM', () => handleSignal('SIGTERM'));
  process.once('SIGINT', () => handleSignal('SIGINT'));

  await app.listen({
    host: config.CONTROL_API_HOST,
    port: config.CONTROL_API_PORT,
  });

  logger.info(
    {
      host: config.CONTROL_API_HOST,
      port: config.CONTROL_API_PORT,
      postgres: database.describeTarget(),
      redis: redis.describeTarget(),
    },
    'control-api listening',
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'Control API failed to start');
  process.exit(1);
});
