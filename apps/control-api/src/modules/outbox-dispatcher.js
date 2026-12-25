import { CONFIG_ACTIVATION_CHANNEL, CREDENTIAL_INVALIDATION_CHANNEL } from './activation-store.js';

/**
 * Bounded transactional outbox dispatcher publishing hint-only events to Redis Pub/Sub.
 * Publication failure never rolls back PostgreSQL state; events retry safely.
 * @param {object} options
 * @param {ReturnType<typeof import('./activation-store.js').createPostgresActivationStore>} options.activationStore
 * @param {(channel: string, message: string) => Promise<number>} options.publish
 * @param {import('@gateforge/observability').Logger} [options.logger]
 */
export function createOutboxDispatcher({ activationStore, publish, logger }) {
  /**
   * Dispatch up to `batchSize` pending outbox events.
   * @param {number} [batchSize]
   * @returns {Promise<{ claimed: number, published: number, failed: number }>}
   */
  async function dispatchOnce(batchSize = 20) {
    const events = await activationStore.claimPendingOutboxEvents(batchSize);
    let published = 0;
    let failed = 0;
    for (const event of events) {
      const channel =
        event.eventType === 'API_KEY_REVOKED' || event.eventType === 'API_KEY_ROTATED'
          ? CREDENTIAL_INVALIDATION_CHANNEL
          : CONFIG_ACTIVATION_CHANNEL;
      try {
        await publish(channel, JSON.stringify(event.payload));
        await activationStore.markOutboxPublished(event.id);
        published++;
      } catch (err) {
        failed++;
        const delayMs = Math.min(30_000, 500 * 2 ** Math.min(event.attemptCount, 6));
        await activationStore.releaseOutboxForRetry({ id: event.id, delayMs });
        logger?.warn({ err, eventId: event.id, channel, delayMs }, 'outbox publish failed');
      }
    }
    return { claimed: events.length, published, failed };
  }

  return { dispatchOnce };
}
