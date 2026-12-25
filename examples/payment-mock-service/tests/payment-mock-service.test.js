import { describe, expect, it } from 'vitest';
import { createPaymentMockService } from '../src/app.js';

describe('@gateforge/example-payment-mock-service', () => {
  it('returns synthetic approval without external payment integration', async () => {
    const app = createPaymentMockService({ instanceId: 'pay-test-1' });
    const res = await app.inject({ method: 'POST', url: '/payments/simulate' });
    expect(res.statusCode).toBe(200);
    expect(res.json().synthetic).toBe(true);
    expect(res.json().authorizationStatus).toBe('MOCK_APPROVED');
    await app.close();
  });
});
