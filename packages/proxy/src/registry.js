import { Pool } from 'undici';
import { ServiceUnavailableError } from '@gateforge/contracts';
import { createSafeDnsLookup, normalizeOrigin } from './ssrf.js';

/**
 * @typedef {object} ManagedPoolEntry
 * @property {string} origin
 * @property {string} basePath
 * @property {string} hostHeader
 * @property {import('@gateforge/contracts').UpstreamConfig} config
 * @property {Pool} pool
 */

/**
 * Manages reusable Undici HTTP connection pools keyed by upstream ID and origin.
 * Uses connection-time DNS validation to mitigate DNS rebinding and drains replaced/removed pools safely.
 */
export class UpstreamPoolRegistry {
  constructor() {
    /** @type {Map<string, ManagedPoolEntry>} */
    this.entries = new Map();
    /** @type {Set<Promise<void>>} */
    this.draining = new Set();
    this.closed = false;
  }

  /**
   * Gracefully drain a pool without aborting in-flight requests.
   * @param {Pool} pool
   */
  drainPool(pool) {
    const task = pool
      .close()
      .catch(() => {})
      .finally(() => {
        this.draining.delete(task);
      });
    this.draining.add(task);
  }

  /**
   * Retrieve or lazily create a reusable Undici Pool for the specified upstream config.
   * Safely drains the old pool if connection settings or destination changed.
   * @param {import('@gateforge/contracts').UpstreamConfig} upstream
   * @param {import('@gateforge/contracts').GatewayDefaults} [defaults]
   * @returns {ManagedPoolEntry}
   */
  getPool(upstream, defaults) {
    if (this.closed) {
      throw new ServiceUnavailableError('Proxy upstream registry is closed.');
    }
    if (!upstream.enabled) {
      throw new ServiceUnavailableError(`Upstream "${upstream.id}" is disabled.`);
    }

    const parsed = new URL(upstream.baseUrl);
    const origin = parsed.origin;
    const normalizedOrigin = normalizeOrigin(upstream.baseUrl);
    const basePath =
      parsed.pathname === '/'
        ? ''
        : parsed.pathname.endsWith('/')
          ? parsed.pathname.slice(0, -1)
          : parsed.pathname;

    const existing = this.entries.get(upstream.id);
    if (
      existing &&
      existing.origin === origin &&
      existing.config.maxConnections === upstream.maxConnections &&
      existing.config.keepAliveTimeoutMs === upstream.keepAliveTimeoutMs &&
      existing.config.connectTimeoutMs === upstream.connectTimeoutMs
    ) {
      return existing;
    }

    if (existing) {
      this.drainPool(existing.pool);
    }

    const allowlist =
      upstream.allowedOrigins && upstream.allowedOrigins.length > 0
        ? upstream.allowedOrigins
        : (defaults?.allowedUpstreamOrigins ?? []);
    const allowPrivateIp = allowlist.some((item) => {
      try {
        return normalizeOrigin(item) === normalizedOrigin;
      } catch {
        return false;
      }
    });

    const pool = new Pool(origin, {
      connections: upstream.maxConnections,
      keepAliveTimeout: upstream.keepAliveTimeoutMs,
      keepAliveMaxTimeout: Math.max(upstream.keepAliveTimeoutMs, 60000),
      pipelining: 1,
      connect: {
        timeout: upstream.connectTimeoutMs,
        lookup: createSafeDnsLookup({ allowPrivateIp }),
      },
    });

    /** @type {ManagedPoolEntry} */
    const entry = {
      origin,
      basePath,
      hostHeader: parsed.host,
      config: upstream,
      pool,
    };
    this.entries.set(upstream.id, entry);
    return entry;
  }

  /**
   * Drain and remove pools whose upstream IDs are no longer present in the active snapshot.
   * Prevents connection/pool leaks across repeated configuration updates.
   * @param {ReadonlySet<string>} activeUpstreamIds
   */
  prune(activeUpstreamIds) {
    for (const [id, entry] of this.entries.entries()) {
      if (!activeUpstreamIds.has(id)) {
        this.entries.delete(id);
        this.drainPool(entry.pool);
      }
    }
  }

  /**
   * Return the number of currently registered active upstream pools.
   * @returns {number}
   */
  size() {
    return this.entries.size;
  }

  /**
   * Gracefully close all active and draining Undici pools. Idempotent.
   */
  async close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    for (const entry of this.entries.values()) {
      this.drainPool(entry.pool);
    }
    this.entries.clear();
    await Promise.all([...this.draining]);
  }
}
