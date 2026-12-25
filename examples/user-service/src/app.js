import Fastify from 'fastify';
import { Headers, ServiceStatus } from '@gateforge/contracts';

const SYNTHETIC_USERS = Object.freeze([
  { id: 'usr-101', name: 'Avery Lin', role: 'admin', tenantId: 'tenant-demo' },
  { id: 'usr-102', name: 'Jordan Patel', role: 'support', tenantId: 'tenant-demo' },
  { id: 'usr-103', name: 'Samira Rao', role: 'viewer', tenantId: 'tenant-demo' },
]);

/**
 * Create the synthetic user-service mock upstream.
 * @param {object} [options]
 * @param {string} [options.instanceId]
 * @returns {import('fastify').FastifyInstance}
 */
export function createUserService({ instanceId = 'user-service-1' } = {}) {
  const app = Fastify({ logger: false });

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header(Headers.INSTANCE_ID, instanceId);
    return payload;
  });

  app.get('/health/live', async () => ({
    status: ServiceStatus.OK,
    service: 'user-service',
    instanceId,
  }));

  app.get('/health/ready', async () => ({
    status: ServiceStatus.OK,
    service: 'user-service',
    instanceId,
  }));

  app.get('/users', async () => ({
    service: 'user-service',
    instanceId,
    data: SYNTHETIC_USERS,
  }));

  app.get('/users/:id', async (request, reply) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const user = SYNTHETIC_USERS.find((item) => item.id === id);
    if (!user) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'User not found.' } });
    }
    return { service: 'user-service', instanceId, data: user };
  });

  app.get('/simulate/delay', async (request) => {
    const query = /** @type {{ ms?: string }} */ (request.query);
    const ms = Math.min(Math.max(Number(query.ms ?? 100), 0), 5000);
    await new Promise((resolve) => setTimeout(resolve, ms));
    return { service: 'user-service', instanceId, delayedMs: ms };
  });

  app.get('/simulate/error', async (request, reply) => {
    const query = /** @type {{ code?: string }} */ (request.query);
    const parsed = Number(query.code ?? 500);
    const statusCode = Number.isInteger(parsed) && parsed >= 400 && parsed <= 599 ? parsed : 500;
    return reply.code(statusCode).send({
      service: 'user-service',
      instanceId,
      simulatedError: true,
      statusCode,
    });
  });

  return app;
}
