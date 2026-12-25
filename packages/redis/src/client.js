import { Redis } from 'ioredis';
import {
  RedisError,
  ServiceStatus,
  parseEnv,
  redisEnvSchema,
  withTimeout,
} from '@gateforge/contracts';

/**
 * @typedef {import('@gateforge/contracts').RedisEnv} RedisEnv
 * @typedef {import('@gateforge/contracts').DependencyCheck} DependencyCheck
 */

/**
 * @typedef {object} RedisManager
 * @property {Redis} client
 * @property {RedisEnv} config
 * @property {() => string} describeTarget
 * @property {() => Redis} getPublisher
 * @property {() => Redis} getSubscriber
 * @property {(timeoutMs?: number) => Promise<DependencyCheck>} checkHealth
 * @property {() => Promise<void>} close
 */

/**
 * Validate raw Redis environment configuration.
 * @param {Record<string, string | undefined>} rawEnv
 * @returns {RedisEnv}
 */
export function loadRedisConfig(rawEnv) {
  return parseEnv(redisEnvSchema, rawEnv);
}

/**
 * Build a credential-free Redis target string for logs and diagnostics.
 * @param {RedisEnv} config
 * @returns {string}
 */
export function describeRedisTarget(config) {
  return `redis://${config.REDIS_HOST}:${config.REDIS_PORT}/${config.REDIS_DB}`;
}

/**
 * Create a single ioredis client with bounded timeouts, controlled retries, and no offline queue buildup.
 * @param {object} options
 * @param {RedisEnv} options.config
 * @param {string} options.role
 * @param {import('@gateforge/contracts').LoggerLike} [options.logger]
 * @returns {Redis}
 */
function createSingleConnection({ config, role, logger }) {
  const client = new Redis({
    host: config.REDIS_HOST,
    port: config.REDIS_PORT,
    password: config.REDIS_PASSWORD || undefined,
    db: config.REDIS_DB,
    connectTimeout: config.REDIS_CONNECT_TIMEOUT_MS,
    commandTimeout: config.REDIS_COMMAND_TIMEOUT_MS,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    lazyConnect: true,
    retryStrategy(times) {
      if (times > config.REDIS_MAX_RETRIES) {
        return null;
      }
      return Math.min(times * 200, 2000);
    },
  });

  const target = describeRedisTarget(config);
  client.on('connect', () => {
    logger?.info({ target, role }, 'redis connecting');
  });
  client.on('ready', () => {
    logger?.info({ target, role }, 'redis ready');
  });
  client.on('close', () => {
    logger?.warn({ target, role }, 'redis connection closed');
  });
  client.on('reconnecting', (/** @type {number} */ delayMs) => {
    logger?.warn({ target, role, delayMs }, 'redis reconnecting');
  });
  client.on('error', (err) => {
    logger?.error({ err, target, role }, 'redis client error');
  });

  return client;
}

/**
 * Gracefully close an ioredis connection with fallback to disconnect().
 * @param {Redis} conn
 * @returns {Promise<void>}
 */
async function safeQuit(conn) {
  if (conn.status === 'end') {
    return;
  }
  try {
    await withTimeout(() => conn.quit(), 2000, 'Redis quit');
  } catch {
    conn.disconnect(false);
  }
}

/**
 * Create a managed Redis connection wrapper.
 * Allocates only the primary command connection initially; Pub/Sub connections are created lazily on demand.
 * Never swallows errors or silently enables fail-open behavior.
 * @param {object} options
 * @param {RedisEnv} options.config
 * @param {import('@gateforge/contracts').LoggerLike} [options.logger]
 * @returns {RedisManager}
 */
export function createRedisManager({ config, logger }) {
  const client = createSingleConnection({ config, role: 'command', logger });
  /** @type {Redis | null} */
  let publisher = null;
  /** @type {Redis | null} */
  let subscriber = null;
  let closed = false;

  /**
   * Ensure connection is open before issuing a command.
   * @param {Redis} conn
   */
  async function ensureConnected(conn) {
    if (conn.status === 'wait') {
      await conn.connect();
    }
  }

  /**
   * Lazily create or return the dedicated Pub/Sub publisher connection.
   * @returns {Redis}
   */
  function getPublisher() {
    if (closed) {
      throw new RedisError('Redis manager is closed.');
    }
    if (!publisher) {
      publisher = createSingleConnection({ config, role: 'publisher', logger });
    }
    return publisher;
  }

  /**
   * Lazily create or return the dedicated Pub/Sub subscriber connection.
   * @returns {Redis}
   */
  function getSubscriber() {
    if (closed) {
      throw new RedisError('Redis manager is closed.');
    }
    if (!subscriber) {
      subscriber = createSingleConnection({ config, role: 'subscriber', logger });
    }
    return subscriber;
  }

  /**
   * Bounded Redis PING health check.
   * @param {number} [timeoutMs]
   * @returns {Promise<DependencyCheck>}
   */
  async function checkHealth(timeoutMs = 2000) {
    const startNs = process.hrtime.bigint();
    if (closed) {
      return { status: ServiceStatus.UNAVAILABLE, latencyMs: 0, error: 'Redis manager is closed' };
    }
    try {
      await withTimeout(
        async () => {
          await ensureConnected(client);
          const reply = await client.ping();
          if (reply !== 'PONG') {
            throw new Error(`Unexpected PING reply: ${reply}`);
          }
        },
        timeoutMs,
        'Redis health check',
      );
      const latencyMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      return { status: ServiceStatus.OK, latencyMs: Number(latencyMs.toFixed(3)) };
    } catch (err) {
      const latencyMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      logger?.warn({ err, target: describeRedisTarget(config) }, 'redis health check failed');
      return {
        status: ServiceStatus.UNAVAILABLE,
        latencyMs: Number(latencyMs.toFixed(3)),
        error: 'Redis unavailable',
      };
    }
  }

  /**
   * Close all opened Redis connections gracefully. Idempotent.
   */
  async function close() {
    if (closed) {
      return;
    }
    closed = true;
    /** @type {Redis[]} */
    const connections = [client];
    if (publisher) {
      connections.push(publisher);
    }
    if (subscriber) {
      connections.push(subscriber);
    }
    await Promise.all(connections.map(safeQuit));
  }

  return {
    client,
    config,
    describeTarget: () => describeRedisTarget(config),
    getPublisher,
    getSubscriber,
    checkHealth,
    close,
  };
}
