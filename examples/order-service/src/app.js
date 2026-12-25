import { Readable } from 'node:stream';
import Fastify from 'fastify';
import { Headers, ServiceStatus } from '@gateforge/contracts';

const SYNTHETIC_ORDERS = Object.freeze([
  { id: '42', userId: 'usr-101', totalCents: 4999, currency: 'USD', status: 'confirmed' },
  { id: '43', userId: 'usr-102', totalCents: 12900, currency: 'USD', status: 'pending' },
]);

/**
 * Create the synthetic order-service mock upstream.
 * @param {object} [options]
 * @param {string} [options.instanceId]
 * @returns {import('fastify').FastifyInstance}
 */
export function createOrderService({ instanceId = 'order-service-1' } = {}) {
  const app = Fastify({ logger: false });

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header(Headers.INSTANCE_ID, instanceId);
    return payload;
  });

  app.get('/health/live', async () => ({
    status: ServiceStatus.OK,
    service: 'order-service',
    instanceId,
  }));

  app.get('/health/ready', async () => ({
    status: ServiceStatus.OK,
    service: 'order-service',
    instanceId,
  }));

  app.get('/orders', async () => ({
    service: 'order-service',
    instanceId,
    data: SYNTHETIC_ORDERS,
  }));

  app.get('/orders/:id', async (request, reply) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    const order = SYNTHETIC_ORDERS.find((item) => item.id === id);
    if (!order) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Order not found.' } });
    }
    return { service: 'order-service', instanceId, data: order };
  });

  app.post('/orders', async (request, reply) => {
    return reply.code(201).send({
      service: 'order-service',
      instanceId,
      data: {
        id: 'synthetic-new',
        accepted: true,
        payload: request.body ?? null,
      },
    });
  });

  app.put('/orders/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    return {
      service: 'order-service',
      instanceId,
      method: 'PUT',
      id,
      payload: request.body ?? null,
    };
  });

  app.patch('/orders/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    return {
      service: 'order-service',
      instanceId,
      method: 'PATCH',
      id,
      payload: request.body ?? null,
    };
  });

  app.delete('/orders/:id', async (request) => {
    const { id } = /** @type {{ id: string }} */ (request.params);
    return {
      service: 'order-service',
      instanceId,
      method: 'DELETE',
      id,
      deleted: true,
    };
  });

  app.get('/echo', async (request) => ({
    service: 'order-service',
    instanceId,
    url: request.raw.url,
    query: request.query,
    headers: request.headers,
  }));

  app.get('/stream/large', async (request, reply) => {
    const query = /** @type {{ chunks?: string, chunkSize?: string }} */ (request.query);
    const chunks = Math.min(Math.max(Number(query.chunks ?? 16), 1), 128);
    const chunkSize = Math.min(Math.max(Number(query.chunkSize ?? 16384), 1), 65536);
    const payload = Buffer.alloc(chunkSize, 'g');
    let emitted = 0;

    const stream = new Readable({
      read() {
        if (emitted >= chunks) {
          this.push(null);
          return;
        }
        emitted += 1;
        this.push(payload);
      },
    });

    reply.header('content-type', 'application/octet-stream');
    reply.header('x-stream-chunks', String(chunks));
    return reply.send(stream);
  });

  app.get('/simulate/delay', async (request) => {
    const query = /** @type {{ ms?: string }} */ (request.query);
    const ms = Math.min(Math.max(Number(query.ms ?? 100), 0), 5000);
    await new Promise((resolve) => setTimeout(resolve, ms));
    return { service: 'order-service', instanceId, delayedMs: ms };
  });

  app.get('/simulate/error', async (request, reply) => {
    const query = /** @type {{ code?: string }} */ (request.query);
    const parsed = Number(query.code ?? 500);
    const statusCode = Number.isInteger(parsed) && parsed >= 400 && parsed <= 599 ? parsed : 500;
    return reply.code(statusCode).send({
      service: 'order-service',
      instanceId,
      simulatedError: true,
      statusCode,
    });
  });

  return app;
}
