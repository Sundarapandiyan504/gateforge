/**
 * Supported circuit breaker states.
 */
export const CircuitState = Object.freeze({
  CLOSED: 'CLOSED',
  OPEN: 'OPEN',
  HALF_OPEN: 'HALF_OPEN',
});

/**
 * Per-instance circuit breaker with bounded failure window, testable monotonic clock,
 * and strict concurrency cap on HALF_OPEN recovery probes.
 */
export class CircuitBreaker {
  /**
   * @param {object} [options]
   * @param {string} [options.instanceId]
   * @param {number} [options.failureThreshold]
   * @param {number} [options.observationWindowMs]
   * @param {number} [options.openDurationMs]
   * @param {number} [options.halfOpenMaxProbes]
   * @param {number} [options.recoverySuccessThreshold]
   * @param {() => number} [options.nowMs]
   * @param {(evt: { instanceId: string, from: string, to: string }) => void} [options.onTransition]
   */
  constructor({
    instanceId = 'default',
    failureThreshold = 5,
    observationWindowMs = 30_000,
    openDurationMs = 15_000,
    halfOpenMaxProbes = 1,
    recoverySuccessThreshold = 2,
    nowMs = () => Date.now(),
    onTransition,
  } = {}) {
    this.instanceId = instanceId;
    this.failureThreshold = failureThreshold;
    this.observationWindowMs = observationWindowMs;
    this.openDurationMs = openDurationMs;
    this.halfOpenMaxProbes = Math.max(1, halfOpenMaxProbes);
    this.recoverySuccessThreshold = Math.max(1, recoverySuccessThreshold);
    this.nowMs = nowMs;
    this.onTransition = onTransition;

    /** @type {'CLOSED' | 'OPEN' | 'HALF_OPEN'} */
    this.state = CircuitState.CLOSED;
    /** @type {number[]} */
    this.failureTimestamps = [];
    this.openedAtMs = 0;
    this.halfOpenInFlight = 0;
    this.halfOpenSuccesses = 0;
  }

  /**
   * @param {'CLOSED' | 'OPEN' | 'HALF_OPEN'} nextState
   */
  transitionTo(nextState) {
    if (this.state === nextState) {
      return;
    }
    const from = this.state;
    this.state = nextState;
    if (nextState === CircuitState.OPEN) {
      this.openedAtMs = this.nowMs();
      this.halfOpenInFlight = 0;
      this.halfOpenSuccesses = 0;
    } else if (nextState === CircuitState.HALF_OPEN) {
      this.halfOpenInFlight = 0;
      this.halfOpenSuccesses = 0;
    } else {
      this.failureTimestamps = [];
      this.halfOpenInFlight = 0;
      this.halfOpenSuccesses = 0;
    }
    this.onTransition?.({ instanceId: this.instanceId, from, to: nextState });
  }

  /**
   * Prune failure timestamps older than observationWindowMs.
   */
  pruneFailures() {
    const cutoff = this.nowMs() - this.observationWindowMs;
    while (this.failureTimestamps.length > 0 && this.failureTimestamps[0] < cutoff) {
      this.failureTimestamps.shift();
    }
  }

  /**
   * Non-mutating check indicating whether the instance may currently be considered for selection.
   * @returns {boolean}
   */
  canExecute() {
    if (this.state === CircuitState.CLOSED) {
      return true;
    }
    if (this.state === CircuitState.OPEN) {
      return this.nowMs() - this.openedAtMs >= this.openDurationMs;
    }
    return this.halfOpenInFlight < this.halfOpenMaxProbes;
  }

  /**
   * Acquire execution permission. Returns a `permit` token (`isHalfOpen`) or `null` if rejected.
   * Enforces strict halfOpenMaxProbes concurrency limit.
   * @returns {{ isHalfOpen: boolean } | null}
   */
  acquire() {
    if (this.state === CircuitState.CLOSED) {
      return { isHalfOpen: false };
    }
    if (this.state === CircuitState.OPEN) {
      if (this.nowMs() - this.openedAtMs < this.openDurationMs) {
        return null;
      }
      this.transitionTo(CircuitState.HALF_OPEN);
    }
    if (this.halfOpenInFlight >= this.halfOpenMaxProbes) {
      return null;
    }
    this.halfOpenInFlight += 1;
    return { isHalfOpen: true };
  }

  /**
   * Record a successful execution outcome.
   * @param {{ isHalfOpen: boolean }} permit
   */
  recordSuccess(permit) {
    if (this.state === CircuitState.HALF_OPEN && permit.isHalfOpen) {
      this.halfOpenInFlight = Math.max(0, this.halfOpenInFlight - 1);
      this.halfOpenSuccesses += 1;
      if (this.halfOpenSuccesses >= this.recoverySuccessThreshold) {
        this.transitionTo(CircuitState.CLOSED);
      }
    }
  }

  /**
   * Record an upstream failure outcome.
   * @param {{ isHalfOpen: boolean }} permit
   */
  recordFailure(permit) {
    if (this.state === CircuitState.HALF_OPEN && permit.isHalfOpen) {
      this.halfOpenInFlight = Math.max(0, this.halfOpenInFlight - 1);
      this.transitionTo(CircuitState.OPEN);
      return;
    }
    if (this.state === CircuitState.CLOSED) {
      this.pruneFailures();
      this.failureTimestamps.push(this.nowMs());
      if (this.failureTimestamps.length > this.failureThreshold * 2) {
        this.failureTimestamps.shift();
      }
      if (this.failureTimestamps.length >= this.failureThreshold) {
        this.transitionTo(CircuitState.OPEN);
      }
    }
  }
}
