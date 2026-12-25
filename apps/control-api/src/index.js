import { createApiKeyService, createJwtVerifier } from '@gateforge/authentication';
import { createDatabaseClient, createPostgresApiKeyStore } from '@gateforge/database';
import { createLogger } from '@gateforge/observability';
import { createRedisManager } from '@gateforge/redis';
import { createDatabaseAdminAuthenticator } from './admin-jwt-auth.js';
import { createControlApiApp } from './app.js';
import { loadControlApiConfig } from './config.js';
import { createPostgresActivationStore } from './modules/activation-store.js';
import { createPostgresPreviewStore } from './modules/preview-store.js';
import { createPostgresControlPlaneStore } from './postgres-store.js';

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
  if (config.NODE_ENV === 'production') {
    if (apiKeyHmacSecret.length < 16 || internalServiceToken.length < 16) {
      throw new Error(
        'Production startup requires AUTH_API_KEY_HMAC_SECRET and INTERNAL_SERVICE_TOKEN (>=16 chars).',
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
    apiKeyHmacSecret.length >= 16
      ? {
          store,
          previewStore,
          activationStore,
          internalServiceToken,
          apiKeyService: createApiKeyService({
            hmacSecret: apiKeyHmacSecret,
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
