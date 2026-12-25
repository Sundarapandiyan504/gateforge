import {
  ConfigurationError,
  computeCanonicalDigest,
  gatewaySnapshotConfigSchema,
} from '@gateforge/contracts';
import { compileRouteIndex } from './compiler.js';

/**
 * @typedef {object} CompiledGatewaySnapshot
 * @property {string} version
 * @property {string} digest
 * @property {number} loadedAtMs
 * @property {import('@gateforge/contracts').GatewayDefaults} defaults
 * @property {ReadonlyMap<string, import('@gateforge/contracts').UpstreamConfig>} upstreamsById
 * @property {import('./compiler.js').CompiledRouteIndex} routeIndex
 */

/**
 * Validate, compile, and digest a raw gateway configuration into an immutable snapshot.
 * Optionally accepts an upstream validator callback (used for SSRF / allowlist enforcement).
 * @param {unknown} rawConfig
 * @param {object} [options]
 * @param {(upstream: import('@gateforge/contracts').UpstreamConfig, defaults: import('@gateforge/contracts').GatewayDefaults) => void} [options.validateUpstream]
 * @returns {CompiledGatewaySnapshot}
 */
export function buildCompiledSnapshot(rawConfig, options = {}) {
  const parsed = gatewaySnapshotConfigSchema.safeParse(rawConfig);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => ({
      path: issue.path.join('.') || 'config',
      message: issue.message,
    }));
    throw new ConfigurationError(
      `Invalid gateway snapshot configuration: ${details.map((d) => d.path).join(', ')}`,
      details,
    );
  }

  const config = parsed.data;
  /** @type {Map<string, import('@gateforge/contracts').UpstreamConfig>} */
  const upstreamsById = new Map();

  for (const upstream of config.upstreams) {
    if (upstreamsById.has(upstream.id)) {
      throw new ConfigurationError(`Duplicate upstream id "${upstream.id}".`);
    }
    if (options.validateUpstream) {
      options.validateUpstream(upstream, config.defaults);
    }
    upstreamsById.set(upstream.id, Object.freeze({ ...upstream }));
  }

  const routeIndex = compileRouteIndex(config.routes, upstreamsById);
  const digest = computeCanonicalDigest(config);

  return Object.freeze({
    version: config.version,
    digest,
    loadedAtMs: Date.now(),
    defaults: Object.freeze({ ...config.defaults }),
    upstreamsById,
    routeIndex,
  });
}

/**
 * Holds the active immutable gateway snapshot and supports atomic replacement.
 * Invalid candidate configurations are rejected without disturbing the active snapshot.
 */
export class SnapshotManager {
  /**
   * @param {object} [options]
   * @param {(upstream: import('@gateforge/contracts').UpstreamConfig, defaults: import('@gateforge/contracts').GatewayDefaults) => void} [options.validateUpstream]
   */
  constructor(options = {}) {
    /** @type {CompiledGatewaySnapshot | null} */
    this.current = null;
    this.validateUpstream = options.validateUpstream;
  }

  /**
   * Validate, compile, and atomically replace the active configuration snapshot.
   * Throws ConfigurationError on invalid input while keeping the prior valid snapshot intact.
   * @param {unknown} rawConfig
   * @returns {CompiledGatewaySnapshot}
   */
  replace(rawConfig) {
    const nextSnapshot = buildCompiledSnapshot(rawConfig, {
      validateUpstream: this.validateUpstream,
    });
    this.current = nextSnapshot;
    return nextSnapshot;
  }

  /**
   * Return the current immutable snapshot (or null if none loaded yet).
   * @returns {CompiledGatewaySnapshot | null}
   */
  getCurrent() {
    return this.current;
  }
}
