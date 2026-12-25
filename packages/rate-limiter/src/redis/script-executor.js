import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RedisError, TimeoutError, withTimeout } from '@gateforge/contracts';
import { TOKEN_SCALE, computeBucketTtlMs } from '../schemas/rate-limit-schema.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_SCRIPT_PATH = join(__dirname, '..', 'scripts', 'token-bucket.lua');

/**
 * Minimal Redis command interface needed by the Lua script executor.
 * @typedef {object} RedisScriptClient
 * @property {string} [status]
 * @property {() => Promise<unknown>} [connect]
 * @property {(script: string) => Promise<string>} scriptLoad
 * @property {(sha: string, keyCount: number, ...args: (string | number)[]) => Promise<unknown>} evalsha
 */

/**
 * Wrap an ioredis instance into the minimal RedisScriptClient interface.
 * @param {import('@gateforge/redis').RedisManager['client']} client
 * @returns {RedisScriptClient}
 */
export function wrapIoRedisClient(client) {
  return {
    get status() {
      return client.status;
    },
    connect: () => client.connect(),
    scriptLoad: async (script) => String(await client.script('LOAD', script)),
    evalsha: (sha, keyCount, ...args) => client.evalsha(sha, keyCount, ...args),
  };
}

/**
 * Manages cached loading and bounded EVALSHA execution of the token bucket Lua script.
 * Recovers automatically from NOSCRIPT (e.g., Redis restart or SCRIPT FLUSH).
 * NEVER blindly retries after ambiguous timeouts to avoid double token consumption.
 */
export class TokenBucketScriptExecutor {
  /**
   * @param {object} options
   * @param {RedisScriptClient} options.client
   * @param {string} [options.scriptPath]
   * @param {import('../schemas/rate-limit-schema.js').RateLimitMetricsHooks} [options.metrics]
   */
  constructor({ client, scriptPath = DEFAULT_SCRIPT_PATH, metrics }) {
    this.client = client;
    this.scriptPath = scriptPath;
    this.metrics = metrics;
    /** @type {string | null} */
    this.scriptSource = null;
    /** @type {string | null} */
    this.scriptSha = null;
    /** @type {Promise<string> | null} */
    this.loadingPromise = null;
  }

  /**
   * Read the Lua script once from disk and load it into Redis, caching the SHA.
   * Coalesces concurrent loads into a single in-flight promise to prevent NOSCRIPT storms.
   * @param {number} timeoutMs
   * @returns {Promise<string>}
   */
  async ensureScriptLoaded(timeoutMs) {
    if (this.scriptSha) {
      return this.scriptSha;
    }
    if (this.loadingPromise) {
      return this.loadingPromise;
    }
    this.loadingPromise = (async () => {
      if (!this.scriptSource) {
        this.scriptSource = await readFile(this.scriptPath, 'utf8');
      }
      if (this.client.status === 'wait' && this.client.connect) {
        await withTimeout(
          () => /** @type {() => Promise<unknown>} */ (this.client.connect)(),
          timeoutMs,
          'Redis connect',
        );
      }
      const sha = await withTimeout(
        () => this.client.scriptLoad(/** @type {string} */ (this.scriptSource)),
        timeoutMs,
        'Redis SCRIPT LOAD',
      );
      this.scriptSha = sha;
      this.metrics?.onScriptReload?.();
      return sha;
    })().finally(() => {
      this.loadingPromise = null;
    });

    return this.loadingPromise;
  }

  /**
   * Execute one atomic token bucket consume operation against Redis.
   * @param {object} options
   * @param {string} options.key
   * @param {import('../schemas/rate-limit-schema.js').RateLimitPolicy} options.policy
   * @returns {Promise<import('../schemas/rate-limit-schema.js').RateLimitDecision>}
   */
  async consume({ key, policy }) {
    const args = [
      policy.capacity * TOKEN_SCALE,
      policy.refillRate * TOKEN_SCALE,
      policy.refillIntervalMs,
      policy.requestCost * TOKEN_SCALE,
      computeBucketTtlMs(policy),
    ];

    try {
      const sha = await this.ensureScriptLoaded(policy.operationTimeoutMs);
      let rawResult;
      try {
        rawResult = await withTimeout(
          () => this.client.evalsha(sha, 1, key, ...args),
          policy.operationTimeoutMs,
          'Redis EVALSHA token bucket',
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('NOSCRIPT')) {
          // Safe to reload and retry once because Redis confirmed script was NOT executed.
          this.scriptSha = null;
          const reloadedSha = await this.ensureScriptLoaded(policy.operationTimeoutMs);
          rawResult = await withTimeout(
            () => this.client.evalsha(reloadedSha, 1, key, ...args),
            policy.operationTimeoutMs,
            'Redis EVALSHA token bucket retry',
          );
        } else {
          throw err;
        }
      }

      if (!Array.isArray(rawResult) || rawResult.length < 4) {
        throw new RedisError('Malformed Lua token bucket response from Redis.');
      }

      const allowed = Number(rawResult[0]) === 1;
      const remainingScaled = Number(rawResult[1]);
      const retryAfterMs = Number(rawResult[2]);
      const resetAfterMs = Number(rawResult[3]);

      return {
        allowed,
        remainingTokens: Math.max(0, Math.floor(remainingScaled / TOKEN_SCALE)),
        capacity: policy.capacity,
        retryAfterMs: Math.max(0, retryAfterMs),
        resetAfterMs: Math.max(0, resetAfterMs),
        reason: allowed ? 'ALLOWED' : 'RATE_LIMITED',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('timed out')) {
        throw new TimeoutError('Rate limiter Redis operation timed out.', err);
      }
      if (err instanceof RedisError || err instanceof TimeoutError) {
        throw err;
      }
      throw new RedisError('Rate limiter Redis execution failed.', err);
    }
  }
}
