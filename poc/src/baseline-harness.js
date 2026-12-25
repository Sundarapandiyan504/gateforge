import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { evaluatePolicy } from './evaluator.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const POC_ROOT = join(__dirname, '..');

/**
 * @typedef {import('./evaluator.js').GatewayConfig} GatewayConfig
 * @typedef {import('./evaluator.js').RequestFixture} RequestFixture
 */

/**
 * @param {string} relPath
 * @returns {Promise<unknown>}
 */
async function loadJson(relPath) {
  const raw = await readFile(join(POC_ROOT, relPath), 'utf8');
  return JSON.parse(raw);
}

/**
 * Start a minimal HTTP server representing a traditional live gateway + mock upstream harness.
 * Used in Phase 0 to measure baseline HTTP-test-harness latency and detection blind spots.
 * @param {GatewayConfig} config
 * @returns {Promise<{ port: number, getUpstreamCalls: () => number, close: () => Promise<void> }>}
 */
async function startHarnessGateway(config) {
  let upstreamCalls = 0;

  const server = http.createServer((req, res) => {
    const method = req.method ?? 'GET';
    const path = req.url ?? '/';
    const roleHeader = req.headers['x-test-role'];
    const role = typeof roleHeader === 'string' ? roleHeader : null;
    const redisDown = req.headers['x-test-redis-down'] === 'true';

    const decision = evaluatePolicy(config, {
      host: 'api.gateforge.local',
      method,
      path,
      identity: role ? { tenantId: 'tenant-demo', role } : null,
      simulated: { remainingTokens: redisDown ? 0 : 5, redisAvailable: !redisDown },
    });

    if (decision.decision === 'ALLOW') {
      upstreamCalls += 1;
    }

    res.writeHead(decision.statusCode, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        decision: decision.decision,
        statusCode: decision.statusCode,
        upstreamPool: decision.upstreamPool,
      }),
    );
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to resolve ephemeral harness port');
  }

  return {
    port: address.port,
    getUpstreamCalls: () => upstreamCalls,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve(undefined)));
      }),
  };
}

/**
 * Send a single fixture request over real HTTP to the harness gateway.
 * @param {number} port
 * @param {RequestFixture} fixture
 * @returns {Promise<{ statusCode: number, upstreamPool: string | null }>}
 */
async function sendHttpFixture(port, fixture) {
  /** @type {Record<string, string>} */
  const headers = {
    host: fixture.request.host,
  };
  if (fixture.request.identity) {
    headers['x-test-role'] = fixture.request.identity.role;
  }
  if (!fixture.request.simulated.redisAvailable) {
    headers['x-test-redis-down'] = 'true';
  }

  const response = await fetch(`http://127.0.0.1:${port}${fixture.request.path}`, {
    method: fixture.request.method,
    headers,
  });
  const body = /** @type {{ statusCode: number, upstreamPool: string | null }} */ (
    await response.json()
  );
  return body;
}

async function main() {
  const fixtures = /** @type {RequestFixture[]} */ (await loadJson('fixtures/requests.json'));
  const scenarios = [
    'configs/candidate-auth-regression.json',
    'configs/candidate-route-regression.json',
    'configs/candidate-quota-regression.json',
    'configs/candidate-safe.json',
  ];

  console.log('=== Baseline Comparison: Local HTTP Request Test Harness ===\n');

  for (const scenarioPath of scenarios) {
    const config = /** @type {GatewayConfig} */ (await loadJson(scenarioPath));
    const start = performance.now();
    const harness = await startHarnessGateway(config);
    let failures = 0;

    try {
      for (const fixture of fixtures) {
        const result = await sendHttpFixture(harness.port, fixture);
        const upstreamOk =
          fixture.expected.upstreamPool === undefined ||
          result.upstreamPool === fixture.expected.upstreamPool;
        if (result.statusCode !== fixture.expected.statusCode || !upstreamOk) {
          failures += 1;
        }
      }
    } finally {
      await harness.close();
    }

    const elapsedMs = performance.now() - start;
    console.log(`Candidate: ${config.version}`);
    console.log(`  Failures caught: ${failures}/${fixtures.length}`);
    console.log(`  Upstream calls:  ${harness.getUpstreamCalls()}`);
    console.log(`  Latency (incl. server boot + HTTP): ${elapsedMs.toFixed(3)} ms`);
    console.log(
      `  Quota burst/refill weakening detected? NO (status-code assertions alone miss burst 5->500, refill 2->100)`,
    );
    console.log('');
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
