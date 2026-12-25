import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import {
  DatabaseError,
  ServiceStatus,
  parseEnv,
  postgresEnvSchema,
  withTimeout,
} from '@gateforge/contracts';

const { Pool } = pg;

/**
 * @typedef {import('./types.js').GateForgeDatabase} GateForgeDatabase
 * @typedef {import('@gateforge/contracts').PostgresEnv} PostgresEnv
 * @typedef {import('@gateforge/contracts').DependencyCheck} DependencyCheck
 */

/**
 * @typedef {object} DatabaseClient
 * @property {pg.Pool} pool
 * @property {Kysely<GateForgeDatabase>} db
 * @property {PostgresEnv} config
 * @property {() => string} describeTarget
 * @property {(timeoutMs?: number) => Promise<DependencyCheck>} checkHealth
 * @property {<T>(fn: (trx: import('kysely').Transaction<GateForgeDatabase>) => Promise<T>) => Promise<T>} withTransaction
 * @property {() => Promise<void>} close
 */

/**
 * Validate raw PostgreSQL environment configuration.
 * @param {Record<string, string | undefined>} rawEnv
 * @returns {PostgresEnv}
 */
export function loadDatabaseConfig(rawEnv) {
  return parseEnv(postgresEnvSchema, rawEnv);
}

/**
 * Build a credential-free description of the PostgreSQL target for logging.
 * @param {PostgresEnv} config
 * @returns {string}
 */
export function describeDatabaseTarget(config) {
  return `postgresql://${config.PGHOST}:${config.PGPORT}/${config.PGDATABASE} (poolMax=${config.PGPOOL_MAX})`;
}

/**
 * Create a PostgreSQL pool and Kysely client with bounded timeouts and graceful shutdown.
 * Does not log or expose credentials.
 * @param {object} options
 * @param {PostgresEnv} options.config
 * @param {import('@gateforge/contracts').LoggerLike} [options.logger]
 * @returns {DatabaseClient}
 */
export function createDatabaseClient({ config, logger }) {
  const pool = new Pool({
    host: config.PGHOST,
    port: config.PGPORT,
    database: config.PGDATABASE,
    user: config.PGUSER,
    password: config.PGPASSWORD,
    max: config.PGPOOL_MAX,
    connectionTimeoutMillis: config.PG_CONNECT_TIMEOUT_MS,
    statement_timeout: config.PG_STATEMENT_TIMEOUT_MS,
    query_timeout: config.PG_STATEMENT_TIMEOUT_MS,
  });

  pool.on('error', (err) => {
    logger?.error({ err, target: describeDatabaseTarget(config) }, 'postgres pool error');
  });

  /** @type {Kysely<GateForgeDatabase>} */
  const db = new Kysely({
    dialect: new PostgresDialect({ pool }),
  });

  let closed = false;

  /**
   * Execute a bounded readiness query against PostgreSQL.
   * @param {number} [timeoutMs]
   * @returns {Promise<DependencyCheck>}
   */
  async function checkHealth(timeoutMs = 2000) {
    const startNs = process.hrtime.bigint();
    if (closed) {
      return {
        status: ServiceStatus.UNAVAILABLE,
        latencyMs: 0,
        error: 'Database client is closed',
      };
    }
    try {
      await withTimeout(() => sql`SELECT 1`.execute(db), timeoutMs, 'PostgreSQL health check');
      const latencyMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      return { status: ServiceStatus.OK, latencyMs: Number(latencyMs.toFixed(3)) };
    } catch (err) {
      const latencyMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      logger?.warn({ err, target: describeDatabaseTarget(config) }, 'postgres health check failed');
      return {
        status: ServiceStatus.UNAVAILABLE,
        latencyMs: Number(latencyMs.toFixed(3)),
        error: 'Database unavailable',
      };
    }
  }

  /**
   * Execute a callback inside a PostgreSQL transaction with automatic rollback on error.
   * @template T
   * @param {(trx: import('kysely').Transaction<GateForgeDatabase>) => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async function withTransaction(fn) {
    try {
      return await db.transaction().execute(fn);
    } catch (err) {
      throw new DatabaseError('Database transaction failed.', err);
    }
  }

  /**
   * Gracefully close Kysely and the underlying pg connection pool.
   * Safe to call multiple times.
   */
  async function close() {
    if (closed) {
      return;
    }
    closed = true;
    await db.destroy();
  }

  return {
    pool,
    db,
    config,
    describeTarget: () => describeDatabaseTarget(config),
    checkHealth,
    withTransaction,
    close,
  };
}
