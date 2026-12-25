import { describe, expect, it } from 'vitest';
import { createUserService } from '../src/app.js';

describe('@gateforge/example-user-service', () => {
  it('serves deterministic synthetic user data and simulated errors', async () => {
    const app = createUserService({ instanceId: 'user-test-1' });
    const list = await app.inject({ method: 'GET', url: '/users' });
    expect(list.statusCode).toBe(200);
    expect(list.headers['x-gateforge-instance-id']).toBe('user-test-1');
    expect(list.json().data.length).toBeGreaterThan(0);

    const err = await app.inject({ method: 'GET', url: '/simulate/error?code=502' });
    expect(err.statusCode).toBe(502);
    await app.close();
  });
});
