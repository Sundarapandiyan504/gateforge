/**
 * Tracks a single overall request deadline across all retries.
 * Retries MUST check `remainingMs()` and never restart the full timeout budget.
 */
export class RequestDeadline {
  /**
   * @param {number} totalTimeoutMs
   * @param {() => number} [nowMs]
   */
  constructor(totalTimeoutMs, nowMs = () => Date.now()) {
    this.nowMs = nowMs;
    this.deadlineMs = nowMs() + Math.max(1, totalTimeoutMs);
  }

  /**
   * @returns {number}
   */
  remainingMs() {
    return Math.max(0, this.deadlineMs - this.nowMs());
  }

  /**
   * @returns {boolean}
   */
  isExpired() {
    return this.remainingMs() <= 0;
  }
}
