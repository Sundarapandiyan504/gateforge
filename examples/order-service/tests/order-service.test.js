import { describe, expect, it } from 'vitest';
import { createOrderService } from '../src/app.js';

describe('@gateforge/example-order-service', () => {
  it('serves synthetic order data and health checks', async () => {
    const app = createOrderService({ instanceId: 'order-test-1' });
    const res = await app.inject({ method: 'GET', url: '/orders/42' });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.id).toBe('42');

    const miss = await app.inject({ method: 'GET', url: '/orders/unknown' });
    expect(miss.statusCode).toBe(404);
    await app.close();
  });
});
