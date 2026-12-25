import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { RegressionType, compareConfigurations } from '../src/diff.js';
import { canonicalDigest, evaluatePolicy, normalizePath } from '../src/evaluator.js';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const POC_ROOT = join(__dirname, '..');

/**
 * @template T
 * @param {T} obj
 * @returns {T}
 */
function deepFreeze(obj) {
  if (obj !== null && typeof obj === 'object') {
    Object.freeze(obj);
    for (const value of Object.values(obj)) {
      deepFreeze(value);
    }
  }
  return obj;
}

/**
 * @param {string} relPath
 * @returns {Promise<import('../src/evaluator.js').GatewayConfig>}
 */
async function loadConfig(relPath) {
  const raw = await readFile(join(POC_ROOT, relPath), 'utf8');
  return JSON.parse(raw);
}

/**
 * @param {string} relPath
 * @returns {Promise<import('../src/evaluator.js').RequestFixture[]>}
 */
async function loadFixtures(relPath) {
  const raw = await readFile(join(POC_ROOT, relPath), 'utf8');
  return JSON.parse(raw);
}

describe('Phase 0 PoC — Policy Impact Preview', () => {
  it('computes identical canonical digests regardless of object key order', () => {
    const a = { z: 1, a: { d: 2, b: 3 }, arr: [{ y: 1, x: 2 }] };
    const b = { arr: [{ x: 2, y: 1 }], a: { b: 3, d: 2 }, z: 1 };
    expect(canonicalDigest(a)).toBe(canonicalDigest(b));
  });

  it('rejects traversal, double slashes, backslashes, and malformed percent encodings', () => {
    expect(normalizePath('/orders/42/')).toBe('/orders/42');
    expect(normalizePath('/')).toBe('/');
    expect(normalizePath('orders/42')).toBeNull();
    expect(normalizePath('/orders/../admin')).toBeNull();
    expect(normalizePath('/orders//42')).toBeNull();
    expect(normalizePath('/orders\\42')).toBeNull();
    expect(normalizePath('/orders/%E0%A4%A')).toBeNull();
  });

  it('blocks auth regression without mutating inputs or calling upstreams', async () => {
    const base = deepFreeze(await loadConfig('configs/base.json'));
    const candidate = deepFreeze(await loadConfig('configs/candidate-auth-regression.json'));
    const fixtures = deepFreeze(await loadFixtures('fixtures/requests.json'));

    const report = compareConfigurations(base, candidate, fixtures);
    expect(report.upstreamCallsMade).toBe(0);
    expect(report.activationEligible).toBe(false);
    expect(report.passedFixtures).toBe(5);
    expect(report.failedFixtures).toBe(2);
    expect(report.regressions.some((r) => r.type === RegressionType.AUTH_BYPASS)).toBe(true);
  });

  it('blocks route hijacking regression', async () => {
    const base = await loadConfig('configs/base.json');
    const candidate = await loadConfig('configs/candidate-route-regression.json');
    const fixtures = await loadFixtures('fixtures/requests.json');

    const report = compareConfigurations(base, candidate, fixtures);
    expect(report.upstreamCallsMade).toBe(0);
    expect(report.activationEligible).toBe(false);
    expect(report.passedFixtures).toBe(2);
    expect(report.regressions.some((r) => r.type === RegressionType.ROUTE_CHANGED)).toBe(true);
    expect(report.regressions.some((r) => r.type === RegressionType.AUTH_BYPASS)).toBe(true);
  });

  it('blocks quota weakening regression including burst, refill, and fail_open', async () => {
    const base = await loadConfig('configs/base.json');
    const candidate = await loadConfig('configs/candidate-quota-regression.json');
    const fixtures = await loadFixtures('fixtures/requests.json');

    const report = compareConfigurations(base, candidate, fixtures);
    expect(report.upstreamCallsMade).toBe(0);
    expect(report.activationEligible).toBe(false);
    const quotaFindings = report.regressions.filter(
      (r) => r.type === RegressionType.QUOTA_WEAKENED,
    );
    expect(quotaFindings).toHaveLength(3);
  });

  it('allows safe non-overlapping candidate', async () => {
    const base = await loadConfig('configs/base.json');
    const candidate = await loadConfig('configs/candidate-safe.json');
    const fixtures = await loadFixtures('fixtures/requests.json');

    const report = compareConfigurations(base, candidate, fixtures);
    expect(report.upstreamCallsMade).toBe(0);
    expect(report.activationEligible).toBe(true);
    expect(report.passedFixtures).toBe(report.totalFixtures);
    expect(report.regressions).toHaveLength(0);
  });

  it('never retries POST when safeMethodsOnly is enabled', async () => {
    const base = await loadConfig('configs/base.json');
    const decision = evaluatePolicy(base, {
      host: 'api.gateforge.local',
      method: 'POST',
      path: '/orders',
      identity: { tenantId: 'tenant-demo', role: 'customer' },
      simulated: { remainingTokens: 5, redisAvailable: true },
    });
    expect(decision.decision).toBe('ALLOW');
    expect(decision.maxRetryAttempts).toBe(0);
  });

  it('returns exit code 0 for default PoC suite and non-zero for individual failing candidate', async () => {
    const suiteRun = await execFileAsync(process.execPath, [join(POC_ROOT, 'src/run-preview.js')]);
    expect(suiteRun.stdout).toContain('3/3 regression candidates blocked');

    const safeRun = await execFileAsync(process.execPath, [
      join(POC_ROOT, 'src/run-preview.js'),
      '--candidate',
      join(POC_ROOT, 'configs/candidate-safe.json'),
    ]);
    expect(safeRun.stdout).toContain('Eligible:         YES');

    let failingCode = 0;
    try {
      await execFileAsync(process.execPath, [
        join(POC_ROOT, 'src/run-preview.js'),
        '--candidate',
        join(POC_ROOT, 'configs/candidate-auth-regression.json'),
      ]);
    } catch (err) {
      failingCode = /** @type {{ code?: number }} */ (err).code ?? -1;
    }
    expect(failingCode).toBe(1);
  });
});
