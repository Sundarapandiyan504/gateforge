import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { evaluatePolicy } from '../../../poc/src/evaluator.js';
import {
  adaptPocConfigToSnapshot,
  compilePolicySnapshot,
  evaluateRouteDecision,
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const POC_DIR = join(__dirname, '..', '..', '..', 'poc');

describe('@gateforge/policy-core parity with Phase 0 PoC', () => {
  it('matches Phase 0 PoC route & upstream decisions across all configs and fixtures', async () => {
    const fixtures = JSON.parse(await readFile(join(POC_DIR, 'fixtures/requests.json'), 'utf8'));
    const configFiles = [
      'configs/base.json',
      'configs/candidate-auth-regression.json',
      'configs/candidate-route-regression.json',
      'configs/candidate-quota-regression.json',
      'configs/candidate-safe.json',
    ];

    for (const rel of configFiles) {
      const pocConfig = JSON.parse(await readFile(join(POC_DIR, rel), 'utf8'));
      const adapted = adaptPocConfigToSnapshot(pocConfig);
      const compiled = compilePolicySnapshot(adapted);

      for (const fixture of fixtures) {
        const pocDecision = evaluatePolicy(pocConfig, fixture.request);
        const prodDecision = evaluateRouteDecision(compiled, {
          host: fixture.request.host,
          method: fixture.request.method,
          path: fixture.request.path,
        });

        expect(prodDecision.routeId).toBe(pocDecision.routeId);
        expect(prodDecision.upstreamId).toBe(pocDecision.upstreamPool);
      }
    }
  });
});
