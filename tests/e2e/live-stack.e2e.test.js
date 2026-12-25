import { describe, expect, it } from 'vitest';

const GW1 = process.env.GATEWAY_1_URL ?? 'http://127.0.0.1:8080';
const GW2 = process.env.GATEWAY_2_URL ?? 'http://127.0.0.1:8081';
const CONTROL_API = process.env.CONTROL_API_URL ?? 'http://127.0.0.1:8090';
const PROMETHEUS = process.env.PROMETHEUS_URL ?? 'http://127.0.0.1:9090';
const GRAFANA = process.env.GRAFANA_URL ?? 'http://127.0.0.1:3000';
const JAEGER = process.env.JAEGER_URL ?? 'http://127.0.0.1:16686';

/**
 * Compute percentile from sorted numeric array.
 * @param {number[]} sorted
 * @param {number} p
 */
function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(2));
}

describe('Phase 11 Live Stack E2E Verification', () => {
  it('verifies readiness, proxying, security headers, fail-closed auth, and observability', async () => {
    const [gw1Ready, gw2Ready, caReady] = await Promise.all([
      fetch(`${GW1}/health/ready`),
      fetch(`${GW2}/health/ready`),
      fetch(`${CONTROL_API}/health/ready`),
    ]);
    expect(gw1Ready.status).toBe(200);
    expect(gw2Ready.status).toBe(200);
    expect(caReady.status).toBe(200);

    // Control API security headers + fail-closed RBAC even with spoofed headers
    expect(caReady.headers.get('x-content-type-options')).toBe('nosniff');
    expect(caReady.headers.get('x-frame-options')).toBe('DENY');
    expect(caReady.headers.get('referrer-policy')).toBe('no-referrer');
    expect(caReady.headers.get('cache-control')).toBe('no-store');

    const unauth = await fetch(`${CONTROL_API}/v1/tenants`, {
      headers: {
        'x-gateforge-principal': 'adm-super',
        'x-gateforge-roles': 'SUPER_ADMIN',
      },
    });
    // Fail-closed: returns 401 when control-plane routes are mounted without valid JWT,
    // or 404 when AUTH_API_KEY_HMAC_SECRET is unset (routes intentionally unmounted).
    expect([401, 404]).toContain(unauth.status);

    // Proxy through both gateway replicas
    const [u1, o2, p1] = await Promise.all([
      fetch(`${GW1}/users`),
      fetch(`${GW2}/orders`),
      fetch(`${GW1}/payments/simulate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ amount: 50, currency: 'USD' }),
      }),
    ]);
    expect(u1.status).toBe(200);
    expect(o2.status).toBe(200);
    expect(p1.status).toBe(200);

    // Observability stack checks
    const [promTargets, grafanaHealth, jaegerUi] = await Promise.all([
      fetch(`${PROMETHEUS}/api/v1/targets`).then((r) => r.json()),
      fetch(`${GRAFANA}/api/health`).then((r) => r.json()),
      fetch(`${JAEGER}/`),
    ]);
    const activeTargets = promTargets.data?.activeTargets ?? [];
    expect(activeTargets.length).toBeGreaterThanOrEqual(3);
    expect(activeTargets.every((/** @type {{ health: string }} */ t) => t.health === 'up')).toBe(
      true,
    );
    expect(grafanaHealth.database).toBe('ok');
    expect(jaegerUi.status).toBe(200);
  });

  it('executes controlled 500-request smoke load across both gateway replicas', async () => {
    const total = 500;
    const concurrency = 25;
    /** @type {number[]} */
    const latencies = [];
    let errors = 0;

    const startWall = performance.now();
    for (let i = 0; i < total; i += concurrency) {
      const batch = Array.from({ length: Math.min(concurrency, total - i) }, (_, j) => {
        const target = (i + j) % 2 === 0 ? `${GW1}/users` : `${GW2}/orders`;
        const t0 = performance.now();
        return fetch(target)
          .then((res) => {
            latencies.push(performance.now() - t0);
            if (res.status !== 200) errors++;
            return res.arrayBuffer();
          })
          .catch(() => {
            errors++;
          });
      });
      await Promise.all(batch);
    }
    const wallMs = performance.now() - startWall;
    latencies.sort((a, b) => a - b);

    const summary = {
      total,
      errors,
      wallMs: Number(wallMs.toFixed(1)),
      rps: Math.round(total / (wallMs / 1000)),
      p50Ms: percentile(latencies, 50),
      p95Ms: percentile(latencies, 95),
      p99Ms: percentile(latencies, 99),
    };
    console.log('PHASE11_SMOKE_LOAD:', JSON.stringify(summary));
    expect(errors).toBe(0);
    expect(latencies.length).toBe(total);
  });
});
