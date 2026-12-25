import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { compareConfigurations } from './diff.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const POC_ROOT = join(__dirname, '..');

/**
 * @typedef {import('./evaluator.js').GatewayConfig} GatewayConfig
 * @typedef {import('./evaluator.js').RequestFixture} RequestFixture
 */

/**
 * @param {string} filePath
 * @returns {Promise<unknown>}
 */
async function loadJson(filePath) {
  const raw = await readFile(filePath, 'utf8');
  return JSON.parse(raw);
}

/**
 * Print a single Policy Impact Preview report.
 * @param {import('./diff.js').PreviewReport} report
 * @param {number} elapsedMs
 */
function printReport(report, elapsedMs) {
  console.log(`Candidate: ${report.candidateVersion}`);
  console.log(`  Base digest:      ${report.baseDigest.slice(0, 16)}...`);
  console.log(`  Candidate digest: ${report.candidateDigest.slice(0, 16)}...`);
  console.log(`  Fixtures:         ${report.passedFixtures}/${report.totalFixtures} passed`);
  console.log(`  Upstream calls:   ${report.upstreamCallsMade}`);
  console.log(`  Latency:          ${elapsedMs.toFixed(3)} ms`);
  console.log(`  Eligible:         ${report.activationEligible ? 'YES' : 'NO (BLOCKED)'}`);
  if (report.regressions.length > 0) {
    console.log(`  Regressions (${report.regressions.length}):`);
    for (const r of report.regressions) {
      console.log(`    - [${r.severity}] ${r.type} (${r.scope}): ${r.message}`);
    }
  }
  console.log('');
}

/**
 * Parse optional --candidate <path> flag for single-candidate CI evaluation.
 * @param {string[]} argv
 * @returns {string | null}
 */
function parseCandidateArg(argv) {
  const idx = argv.indexOf('--candidate');
  if (idx === -1) {
    return null;
  }
  const value = argv[idx + 1];
  if (!value) {
    throw new Error('Missing file path after --candidate');
  }
  return value;
}

async function main() {
  const baseConfig = /** @type {GatewayConfig} */ (
    await loadJson(join(POC_ROOT, 'configs/base.json'))
  );
  const fixtures = /** @type {RequestFixture[]} */ (
    await loadJson(join(POC_ROOT, 'fixtures/requests.json'))
  );

  const singleCandidateArg = parseCandidateArg(process.argv.slice(2));
  if (singleCandidateArg !== null) {
    const candidatePath = resolve(process.cwd(), singleCandidateArg);
    const candidateConfig = /** @type {GatewayConfig} */ (await loadJson(candidatePath));
    const start = performance.now();
    const report = compareConfigurations(baseConfig, candidateConfig, fixtures);
    const elapsedMs = performance.now() - start;

    printReport(report, elapsedMs);
    if (!report.activationEligible) {
      process.exitCode = 1;
    }
    return;
  }

  const scenarios = [
    'configs/candidate-auth-regression.json',
    'configs/candidate-route-regression.json',
    'configs/candidate-quota-regression.json',
    'configs/candidate-safe.json',
  ];

  console.log('=== GateForge Phase 0 PoC: Offline Policy Impact Preview ===\n');
  let blockedCount = 0;

  for (const scenarioPath of scenarios) {
    const candidateConfig = /** @type {GatewayConfig} */ (
      await loadJson(join(POC_ROOT, scenarioPath))
    );
    const start = performance.now();
    const report = compareConfigurations(baseConfig, candidateConfig, fixtures);
    const elapsedMs = performance.now() - start;

    printReport(report, elapsedMs);
    if (!report.activationEligible) {
      blockedCount += 1;
    }
  }

  console.log(`Summary: ${blockedCount}/3 regression candidates blocked; safe candidate allowed.`);
  if (blockedCount !== 3) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
