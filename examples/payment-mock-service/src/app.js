import Fastify from 'fastify';
import { Headers, ServiceStatus } from '@gateforge/contracts';

/**
 * Create a completely synthetic payment mock upstream.
 * NEVER integrates with any real payment processor.
 * @param {object} [options]
 * @param {string} [options.instanceId]
 * @returns {import('fastify').FastifyInstance}
 */
export function createPaymentMockService({ instanceId = 'payment-mock-1' } = {}) {
  const app = Fastify({ logger: false });

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header(Headers.INSTANCE_ID, instanceId);
    return payload;
  });

  app.get('/health/live', async () => ({
    status: ServiceStatus.OK,
    service: 'payment-mock-service',
    instanceId,
  }));

  app.get('/health/ready', async () => ({
    status: ServiceStatus.OK,
    service: 'payment-mock-service',
    instanceId,
  }));

  app.post('/payments/simulate', async (_request, reply) => {
    return reply.code(200).send({
      service: 'payment-mock-service',
      instanceId,
      synthetic: true,
      authorizationStatus: 'MOCK_APPROVED',
    });
  });

  app.get('/simulate/delay', async (request) => {
    const query = /** @type {{ ms?: string }} */ (request.query);
    const ms = Math.min(Math.max(Number(query.ms ?? 100), 0), 5000);
    await new Promise((resolve) => setTimeout(resolve, ms));
    return { service: 'payment-mock-service', instanceId, delayedMs: ms };
  });

  app.get('/simulate/error', async (request, reply) => {
    const query = /** @type {{ code?: string }} */ (request.query);
    const parsed = Number(query.code ?? 503);
    const statusCode = Number.isInteger(parsed) && parsed >= 400 && parsed <= 599 ? parsed : 503;
    return reply.code(statusCode).send({
      service: 'payment-mock-service',
      instanceId,
      simulatedError: true,
      statusCode,
    });
  });

  return app;
}
