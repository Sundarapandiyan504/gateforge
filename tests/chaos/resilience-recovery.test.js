import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const GW1 = process.env.GATEWAY_1_URL ?? 'http://127.0.0.1:8080';
const GW2 = process.env.GATEWAY_2_URL ?? 'http://127.0.0.1:8081';

/** @param {string[]} args */
async function compose(args) {
  await execFileAsync('docker', [
    'compose',
    '--profile',
    'multi-replica',
    '--profile',
    'observability',
    ...args,
  ]);
}

/** @param {string} url */
async function waitForStatus200(url, timeoutMs = 15_000) {
  const t0 = performance.now();
  while (performance.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status === 200) {
        return Number((performance.now() - t0).toFixed(1));
      }
    } catch {
      // retry until timeout
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

describe('Phase 11 Controlled Chaos & Recovery Tests', () => {
  it('survives Jaeger outage with zero gateway errors and recovers cleanly', async () => {
    try {
      await compose(['stop', 'jaeger']);
      const res = await fetch(`${GW1}/users`);
      expect(res.status).toBe(200);
    } finally {
      await compose(['start', 'jaeger']);
      const recoveryMs = await waitForStatus200('http://127.0.0.1:16686/');
      console.log('CHAOS_JAEGER_RECOVERY_MS:', recoveryMs);
    }
  });

  it('isolates single upstream failure (user-service) and measures recovery time', async () => {
    try {
      await compose(['stop', 'user-service']);
      const [bad, good] = await Promise.all([fetch(`${GW1}/users`), fetch(`${GW1}/orders`)]);
      expect(bad.status).toBe(502);
      expect(good.status).toBe(200);
    } finally {
      await compose(['start', 'user-service']);
      const recoveryMs = await waitForStatus200(`${GW1}/users`);
      console.log('CHAOS_UPSTREAM_RECOVERY_MS:', recoveryMs);
    }
  });

  it('continues serving on gateway-1 when gateway-2 stops and measures recovery time', async () => {
    try {
      await compose(['stop', 'gateway-2']);
      const res = await fetch(`${GW1}/orders`);
      expect(res.status).toBe(200);
    } finally {
      await compose(['start', 'gateway-2']);
      const recoveryMs = await waitForStatus200(`${GW2}/orders`);
      console.log('CHAOS_GATEWAY2_RECOVERY_MS:', recoveryMs);
    }
  });
});
