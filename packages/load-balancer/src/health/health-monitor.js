/**
 * Upstream instance health lifecycle states.
 */
export const InstanceHealthState = Object.freeze({
  UNKNOWN: 'UNKNOWN',
  HEALTHY: 'HEALTHY',
  UNHEALTHY: 'UNHEALTHY',
  DRAINING: 'DRAINING',
  DISABLED: 'DISABLED',
});

/**
 * Passive failure categories that DO count as upstream availability failures.
 */
const PASSIVE_FAILURE_CODES = Object.freeze(
  new Set([
    'ECONNREFUSED',
    'ENOTFOUND',
    'ECONNRESET',
    'EAI_AGAIN',
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_BODY_TIMEOUT',
    'UND_ERR_SOCKET',
  ]),
);

/**
 * Classify whether a real request outcome indicates an upstream availability failure.
 * Client errors (401/403/404/429), auth rejections, quota rejections, and client disconnects
 * NEVER count as upstream failures.
 * @param {object} outcome
 * @param {number} [outcome.statusCode]
 * @param {string} [outcome.errorCode]
 * @param {boolean} [outcome.clientAborted]
 * @param {readonly number[]} [outcome.unhealthyStatusCodes]
 * @returns {boolean}
 */
export function isUpstreamFailureOutcome({
  statusCode,
  errorCode,
  clientAborted = false,
  unhealthyStatusCodes = [502, 503, 504],
}) {
  if (clientAborted) {
    return false;
  }
  if (errorCode && PASSIVE_FAILURE_CODES.has(errorCode)) {
    return true;
  }
  if (typeof statusCode === 'number') {
    if (statusCode === 401 || statusCode === 403 || statusCode === 429) {
      return false;
    }
    return unhealthyStatusCodes.includes(statusCode);
  }
  return false;
}

/**
 * Tracks per-instance health transitions from active probes or passive request outcomes.
 */
export class InstanceHealthTracker {
  /**
   * @param {object} [options]
   * @param {number} [options.failureThreshold]
   * @param {number} [options.recoveryThreshold]
   * @param {(evt: { instanceId: string, from: string, to: string, source: 'active' | 'passive' }) => void} [options.onTransition]
   */
  constructor({ failureThreshold = 3, recoveryThreshold = 2, onTransition } = {}) {
    this.failureThreshold = failureThreshold;
    this.recoveryThreshold = recoveryThreshold;
    this.onTransition = onTransition;
    /** @type {Map<string, { state: string, consecutiveFailures: number, consecutiveSuccesses: number }>} */
    this.records = new Map();
  }

  /**
   * @param {string} instanceId
   */
  getOrCreate(instanceId) {
    let rec = this.records.get(instanceId);
    if (!rec) {
      rec = {
        state: InstanceHealthState.UNKNOWN,
        consecutiveFailures: 0,
        consecutiveSuccesses: 0,
      };
      this.records.set(instanceId, rec);
    }
    return rec;
  }

  /**
   * @param {string} instanceId
   * @returns {string}
   */
  getState(instanceId) {
    return this.records.get(instanceId)?.state ?? InstanceHealthState.UNKNOWN;
  }

  /**
   * Eligible for routing when UNKNOWN (initial optimistic grace), or HEALTHY.
   * Excluded when UNHEALTHY, DRAINING, or DISABLED.
   * @param {string} instanceId
   * @returns {boolean}
   */
  isEligible(instanceId) {
    const state = this.getState(instanceId);
    return state === InstanceHealthState.HEALTHY || state === InstanceHealthState.UNKNOWN;
  }

  /**
   * @param {string} instanceId
   * @param {'active' | 'passive'} source
   */
  recordSuccess(instanceId, source = 'active') {
    const rec = this.getOrCreate(instanceId);
    if (rec.state === InstanceHealthState.DISABLED || rec.state === InstanceHealthState.DRAINING) {
      return;
    }
    rec.consecutiveFailures = 0;
    rec.consecutiveSuccesses += 1;

    if (
      rec.state !== InstanceHealthState.HEALTHY &&
      (rec.state === InstanceHealthState.UNKNOWN ||
        rec.consecutiveSuccesses >= this.recoveryThreshold)
    ) {
      const from = rec.state;
      rec.state = InstanceHealthState.HEALTHY;
      this.onTransition?.({ instanceId, from, to: rec.state, source });
    }
  }

  /**
   * @param {string} instanceId
   * @param {'active' | 'passive'} source
   */
  recordFailure(instanceId, source = 'active') {
    const rec = this.getOrCreate(instanceId);
    if (rec.state === InstanceHealthState.DISABLED || rec.state === InstanceHealthState.DRAINING) {
      return;
    }
    rec.consecutiveSuccesses = 0;
    rec.consecutiveFailures += 1;

    if (
      rec.state !== InstanceHealthState.UNHEALTHY &&
      rec.consecutiveFailures >= this.failureThreshold
    ) {
      const from = rec.state;
      rec.state = InstanceHealthState.UNHEALTHY;
      this.onTransition?.({ instanceId, from, to: rec.state, source });
    }
  }

  /**
   * Explicitly mark an instance state (e.g., DRAINING or DISABLED).
   * @param {string} instanceId
   * @param {string} nextState
   */
  setState(instanceId, nextState) {
    const rec = this.getOrCreate(instanceId);
    const from = rec.state;
    rec.state = nextState;
    if (from !== nextState) {
      this.onTransition?.({ instanceId, from, to: nextState, source: 'active' });
    }
  }

  /**
   * Remove state for instances deleted from configuration.
   * @param {ReadonlySet<string>} activeInstanceIds
   */
  prune(activeInstanceIds) {
    for (const id of this.records.keys()) {
      if (!activeInstanceIds.has(id)) {
        this.records.delete(id);
      }
    }
  }
}

/**
 * Periodic active health probe scheduler with bounded concurrency and non-overlapping per-instance probes.
 */
export class ActiveHealthChecker {
  /**
   * @param {object} options
   * @param {InstanceHealthTracker} options.tracker
   * @param {(origin: string, path: string, timeoutMs: number) => Promise<number>} options.probeFn
   * @param {number} [options.intervalMs]
   * @param {number} [options.timeoutMs]
   * @param {string} [options.path]
   * @param {number[]} [options.expectedStatuses]
   * @param {number} [options.maxConcurrency]
   * @param {(labels: { instanceId: string, ok: boolean }) => void} [options.onProbe]
   */
  constructor({
    tracker,
    probeFn,
    intervalMs = 10_000,
    timeoutMs = 2000,
    path = '/health/ready',
    expectedStatuses = [200],
    maxConcurrency = 4,
    onProbe,
  }) {
    this.tracker = tracker;
    this.probeFn = probeFn;
    this.intervalMs = intervalMs;
    this.timeoutMs = timeoutMs;
    this.path = path;
    this.expectedStatuses = new Set(expectedStatuses);
    this.maxConcurrency = Math.max(1, maxConcurrency);
    this.onProbe = onProbe;
    /** @type {Set<string>} */
    this.inFlight = new Set();
    /** @type {Map<string, string>} */
    this.targets = new Map();
    /** @type {ReturnType<typeof setInterval> | null} */
    this.timer = null;
  }

  /**
   * Replace the set of probed instances (`id -> origin`).
   * @param {ReadonlyArray<{ id: string, origin: string, enabled?: boolean }>} instances
   */
  updateTargets(instances) {
    this.targets.clear();
    for (const inst of instances) {
      if (inst.enabled !== false) {
        this.targets.set(inst.id, inst.origin);
      }
    }
  }

  /**
   * Execute one bounded round of probes (never overlapping probes for the same instance).
   */
  async runOnce() {
    const entries = [...this.targets.entries()].filter(([id]) => !this.inFlight.has(id));
    if (entries.length === 0) {
      return;
    }

    let index = 0;
    const worker = async () => {
      while (index < entries.length) {
        const currentIdx = index;
        index += 1;
        const [id, origin] = entries[currentIdx];
        this.inFlight.add(id);
        let ok = false;
        try {
          const status = await this.probeFn(origin, this.path, this.timeoutMs);
          ok = this.expectedStatuses.has(status);
        } catch {
          ok = false;
        } finally {
          this.inFlight.delete(id);
        }
        // Skip recording if instance was removed while probe was in flight
        if (!this.targets.has(id)) {
          continue;
        }
        if (ok) {
          this.tracker.recordSuccess(id, 'active');
        } else {
          this.tracker.recordFailure(id, 'active');
        }
        this.onProbe?.({ instanceId: id, ok });
      }
    };

    const workers = Array.from({ length: Math.min(this.maxConcurrency, entries.length) }, worker);
    await Promise.all(workers);
  }

  start() {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      this.runOnce().catch(() => {});
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.targets.clear();
  }
}
