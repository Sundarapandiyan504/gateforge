import { z } from 'zod';
import { identifierSchema } from '@gateforge/contracts';
import {
  LoadBalanceStrategy,
  RoundRobinBalancer,
  SmoothWeightedRoundRobinBalancer,
} from '../algorithms/balancers.js';
import { InstanceHealthTracker } from '../health/health-monitor.js';

export const upstreamPoolInstanceSchema = z
  .object({
    id: identifierSchema,
    origin: z.string().url(),
    weight: z.number().int().min(1).max(1000).default(1),
    enabled: z.boolean().default(true),
  })
  .strict();

export const upstreamPoolSchema = z
  .object({
    id: identifierSchema,
    strategy: z
      .enum([LoadBalanceStrategy.ROUND_ROBIN, LoadBalanceStrategy.WEIGHTED_ROUND_ROBIN])
      .default(LoadBalanceStrategy.ROUND_ROBIN),
    instances: z.array(upstreamPoolInstanceSchema).min(1),
  })
  .strict();

/**
 * @typedef {z.infer<typeof upstreamPoolInstanceSchema>} UpstreamPoolInstance
 * @typedef {z.infer<typeof upstreamPoolSchema>} UpstreamPoolConfig
 */

/**
 * Manages instance selection for a single upstream pool, filtering out disabled,
 * unhealthy, draining, excluded, and circuit-breaker-open instances.
 */
export class UpstreamPoolSelector {
  /**
   * @param {object} options
   * @param {UpstreamPoolConfig} options.pool
   * @param {InstanceHealthTracker} [options.healthTracker]
   * @param {(instanceId: string) => boolean} [options.canExecuteBreaker]
   */
  constructor({ pool, healthTracker, canExecuteBreaker }) {
    const validated = upstreamPoolSchema.parse(pool);
    const seen = new Set();
    for (const inst of validated.instances) {
      if (seen.has(inst.id)) {
        throw new Error(`Duplicate instance id "${inst.id}" in pool "${validated.id}".`);
      }
      seen.add(inst.id);
    }

    this.pool = validated;
    this.healthTracker = healthTracker ?? new InstanceHealthTracker();
    this.canExecuteBreaker = canExecuteBreaker ?? (() => true);
    /** @type {{ select: (eligible: readonly UpstreamPoolInstance[]) => UpstreamPoolInstance | null }} */
    this.balancer =
      validated.strategy === LoadBalanceStrategy.WEIGHTED_ROUND_ROBIN
        ? new SmoothWeightedRoundRobinBalancer()
        : new RoundRobinBalancer();
  }

  /**
   * Select the next eligible instance, optionally excluding previously attempted instances (for retries).
   * @param {ReadonlySet<string>} [excludeIds]
   * @returns {UpstreamPoolInstance | null}
   */
  select(excludeIds) {
    const eligible = this.pool.instances.filter((inst) => {
      if (!inst.enabled) {
        return false;
      }
      if (excludeIds?.has(inst.id)) {
        return false;
      }
      if (!this.healthTracker.isEligible(inst.id)) {
        return false;
      }
      return this.canExecuteBreaker(inst.id);
    });

    return this.balancer.select(eligible);
  }
}
