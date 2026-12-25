/**
 * Supported load-balancing strategies for MVP.
 * (Least-connections and consistent hashing are deferred as future enhancements.)
 */
export const LoadBalanceStrategy = Object.freeze({
  ROUND_ROBIN: 'ROUND_ROBIN',
  WEIGHTED_ROUND_ROBIN: 'WEIGHTED_ROUND_ROBIN',
});

/**
 * Deterministic sequential round-robin selector with safe counter rollover.
 */
export class RoundRobinBalancer {
  constructor() {
    this.cursor = 0;
  }

  /**
   * Select the next eligible instance from a non-empty list.
   * @template {{ id: string }} T
   * @param {readonly T[]} eligible
   * @returns {T | null}
   */
  select(eligible) {
    if (eligible.length === 0) {
      return null;
    }
    const idx = this.cursor % eligible.length;
    this.cursor = (this.cursor + 1) % 1_000_000_000;
    return eligible[idx];
  }

  reset() {
    this.cursor = 0;
  }
}

/**
 * NGINX-style smooth weighted round-robin balancer.
 * Distributes requests proportionally to instance weights without duplicating entries in memory.
 */
export class SmoothWeightedRoundRobinBalancer {
  constructor() {
    /** @type {Map<string, number>} */
    this.currentWeights = new Map();
  }

  /**
   * Select the next eligible instance proportional to `weight` (positive integer).
   * @template {{ id: string, weight: number }} T
   * @param {readonly T[]} eligible
   * @returns {T | null}
   */
  select(eligible) {
    if (eligible.length === 0) {
      return null;
    }
    if (eligible.length === 1) {
      return eligible[0];
    }

    let totalWeight = 0;
    /** @type {T | null} */
    let chosen = null;
    let bestCurrent = -Infinity;

    for (const instance of eligible) {
      const effectiveWeight = Math.max(1, instance.weight);
      totalWeight += effectiveWeight;
      const nextCurrent = (this.currentWeights.get(instance.id) ?? 0) + effectiveWeight;
      this.currentWeights.set(instance.id, nextCurrent);

      if (nextCurrent > bestCurrent) {
        bestCurrent = nextCurrent;
        chosen = instance;
      }
    }

    if (chosen) {
      this.currentWeights.set(chosen.id, (this.currentWeights.get(chosen.id) ?? 0) - totalWeight);
    }

    // Prune stale weight state for instances no longer in the eligible list
    if (this.currentWeights.size > eligible.length * 2) {
      const liveIds = new Set(eligible.map((item) => item.id));
      for (const id of this.currentWeights.keys()) {
        if (!liveIds.has(id)) {
          this.currentWeights.delete(id);
        }
      }
    }

    return chosen;
  }

  reset() {
    this.currentWeights.clear();
  }
}
