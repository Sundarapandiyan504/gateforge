import { mkdirSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AuthMode } from '@gateforge/authentication';
import { RateLimitFailureMode, RateLimitScope } from '@gateforge/rate-limiter';
import { compilePolicySnapshot, runPolicyImpactPreview } from '@gateforge/policy-core';

const execFileAsync = promisify(execFile);
const GW1 = process.env.GATEWAY_1_URL ?? 'http://127.0.0.1:8080';
const GW2 = process.env.GATEWAY_2_URL ?? 'http://127.0.0.1:8081';

/** @param {number[]} sorted @param {number} p */
function pct(sorted, p) {
  if (sorted.length === 0) return 0;
  return Number(
    sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)].toFixed(2),
  );
}

/**
 * @param {string[]} urls
 * @param {number} total
 * @param {number} concurrency
 */
async function runHttpLoad(urls, total, concurrency) {
  /** @type {number[]} */
  const latencies = [];
  let errors = 0;
  const start = performance.now();
  for (let i = 0; i < total; i += concurrency) {
    const batch = Array.from({ length: Math.min(concurrency, total - i) }, (_, j) => {
      const target = urls[(i + j) % urls.length];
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
  const wallMs = performance.now() - start;
  latencies.sort((a, b) => a - b);
  return {
    total,
    errors,
    wallMs: Number(wallMs.toFixed(1)),
    rps: Math.round(total / (wallMs / 1000)),
    p50Ms: pct(latencies, 50),
    p95Ms: pct(latencies, 95),
    p99Ms: pct(latencies, 99),
  };
}

function runSafetyDatasetBenchmark() {
  const baseCfg = {
    version: '1.0.0',
    defaults: {
      requestTimeoutMs: 5000,
      connectTimeoutMs: 2000,
      maxBodyBytes: 1_048_576,
      allowedUpstreamOrigins: ['http://payments:4003', 'http://orders:4002'],
      trustProxyHeaders: false,
    },
    upstreams: [
      {
        id: 'payments-pool',
        baseUrl: 'http://payments:4003',
        enabled: true,
        timeoutMs: 5000,
        connectTimeoutMs: 2000,
        maxConnections: 16,
        keepAliveTimeoutMs: 30000,
      },
      {
        id: 'orders-pool',
        baseUrl: 'http://orders:4002',
        enabled: true,
        timeoutMs: 5000,
        connectTimeoutMs: 2000,
        maxConnections: 16,
        keepAliveTimeoutMs: 30000,
      },
    ],
    routes: [
      {
        id: 'payment-route',
        name: 'Payments',
        enabled: true,
        methods: ['POST'],
        host: 'api.gateforge.local',
        matchType: 'exact',
        pathPattern: '/api/payments',
        priority: 100,
        upstreamId: 'payments-pool',
        policyRefs: { auth: 'payments-auth', rateLimit: 'payments-rl' },
      },
      {
        id: 'orders-route',
        name: 'Orders',
        enabled: true,
        methods: ['GET'],
        host: 'api.gateforge.local',
        matchType: 'exact',
        pathPattern: '/api/orders',
        priority: 100,
        upstreamId: 'orders-pool',
        policyRefs: { auth: 'orders-auth' },
      },
    ],
  };
  const baseSnap = compilePolicySnapshot(baseCfg);
  const baseAuth = {
    'payments-auth': {
      mode: AuthMode.JWT,
      requiredRoles: ['admin'],
      requiredScopes: ['payments:write'],
      allowedTenants: ['tenant-a'],
      forwardedHeaders: [],
    },
    'orders-auth': {
      mode: AuthMode.JWT,
      requiredRoles: [],
      requiredScopes: ['orders:read'],
      allowedTenants: ['tenant-a'],
      forwardedHeaders: [],
    },
  };
  const baseRl = {
    'payments-rl': {
      policyId: 'payments-rl',
      enabled: true,
      scope: RateLimitScope.TENANT,
      capacity: 100,
      refillRate: 10,
      refillIntervalMs: 1000,
      requestCost: 1,
      failureMode: RateLimitFailureMode.FAIL_CLOSED,
      operationTimeoutMs: 1000,
    },
  };
  const baseRes = {
    'payments-pool': {
      poolId: 'payments-pool',
      instances: { 'p-1': { weight: 5, enabled: true } },
      healthCheckEnabled: true,
      circuitBreakerEnabled: true,
      retryMaxAttempts: 1,
      retryAllowNonIdempotent: false,
      requestDeadlineMs: 5000,
    },
  };
  const fixtures = {
    name: 'safety-bench',
    version: '1.0.0',
    fixtures: [
      {
        id: 'pay-unauth',
        description: 'unauth denied',
        request: { method: 'POST', host: 'api.gateforge.local', path: '/api/payments' },
        identity: { authenticated: false, tenantId: 'tenant-a' },
        expected: { allowed: false, statusCode: 401 },
        mandatory: true,
        tags: ['security'],
      },
      {
        id: 'pay-ok',
        description: 'admin ok',
        request: { method: 'POST', host: 'api.gateforge.local', path: '/api/payments' },
        identity: {
          authenticated: true,
          authenticationType: 'JWT',
          tenantId: 'tenant-a',
          roles: ['admin'],
          scopes: ['payments:write'],
        },
        expected: { allowed: true, statusCode: 200 },
        mandatory: true,
        tags: ['payments'],
      },
      {
        id: 'ord-ok',
        description: 'orders ok',
        request: { method: 'GET', host: 'api.gateforge.local', path: '/api/orders' },
        identity: {
          authenticated: true,
          authenticationType: 'JWT',
          tenantId: 'tenant-a',
          roles: [],
          scopes: ['orders:read'],
        },
        expected: { allowed: true, statusCode: 200, routeId: 'orders-route' },
        mandatory: true,
        tags: ['orders'],
      },
    ],
  };

  /** @type {Array<{ name: string, expectFlagged: boolean, run: () => ReturnType<typeof runPolicyImpactPreview> }>} */
  const cases = [
    {
      name: 'auth-bypass',
      expectFlagged: true,
      run: () =>
        runPolicyImpactPreview({
          tenantId: 't',
          baselineVersionId: 'v1',
          baselineDigest: baseSnap.digest,
          baselineSnapshot: baseSnap,
          baselineAuthPolicies: baseAuth,
          baselineRateLimitPolicies: baseRl,
          baselineResiliencePools: baseRes,
          candidateVersionId: 'v2',
          candidateDigest: 'b'.repeat(64),
          candidateSnapshot: baseSnap,
          candidateAuthPolicies: {
            ...baseAuth,
            'payments-auth': { ...baseAuth['payments-auth'], mode: AuthMode.PUBLIC },
          },
          candidateRateLimitPolicies: baseRl,
          candidateResiliencePools: baseRes,
          fixtureSuiteVersionId: 'f1',
          fixtureSuiteDigest: 'f'.repeat(64),
          fixtureSuite: fixtures,
        }),
    },
    {
      name: 'role-removed',
      expectFlagged: true,
      run: () =>
        runPolicyImpactPreview({
          tenantId: 't',
          baselineVersionId: 'v1',
          baselineDigest: baseSnap.digest,
          baselineSnapshot: baseSnap,
          baselineAuthPolicies: baseAuth,
          candidateVersionId: 'v2',
          candidateDigest: 'b'.repeat(64),
          candidateSnapshot: baseSnap,
          candidateAuthPolicies: {
            ...baseAuth,
            'payments-auth': { ...baseAuth['payments-auth'], requiredRoles: [] },
          },
          fixtureSuiteVersionId: 'f1',
          fixtureSuiteDigest: 'f'.repeat(64),
          fixtureSuite: fixtures,
        }),
    },
    {
      name: 'scope-removed',
      expectFlagged: true,
      run: () =>
        runPolicyImpactPreview({
          tenantId: 't',
          baselineVersionId: 'v1',
          baselineDigest: baseSnap.digest,
          baselineSnapshot: baseSnap,
          baselineAuthPolicies: baseAuth,
          candidateVersionId: 'v2',
          candidateDigest: 'b'.repeat(64),
          candidateSnapshot: baseSnap,
          candidateAuthPolicies: {
            ...baseAuth,
            'orders-auth': { ...baseAuth['orders-auth'], requiredScopes: [] },
          },
          fixtureSuiteVersionId: 'f1',
          fixtureSuiteDigest: 'f'.repeat(64),
          fixtureSuite: fixtures,
        }),
    },
    {
      name: 'cross-tenant',
      expectFlagged: true,
      run: () =>
        runPolicyImpactPreview({
          tenantId: 't',
          baselineVersionId: 'v1',
          baselineDigest: baseSnap.digest,
          baselineSnapshot: baseSnap,
          baselineAuthPolicies: baseAuth,
          candidateVersionId: 'v2',
          candidateDigest: 'b'.repeat(64),
          candidateSnapshot: baseSnap,
          candidateAuthPolicies: {
            ...baseAuth,
            'payments-auth': {
              ...baseAuth['payments-auth'],
              allowedTenants: ['tenant-a', 'tenant-b'],
            },
          },
          fixtureSuiteVersionId: 'f1',
          fixtureSuiteDigest: 'f'.repeat(64),
          fixtureSuite: fixtures,
        }),
    },
    {
      name: 'quota-weakened',
      expectFlagged: true,
      run: () =>
        runPolicyImpactPreview({
          tenantId: 't',
          baselineVersionId: 'v1',
          baselineDigest: baseSnap.digest,
          baselineSnapshot: baseSnap,
          baselineAuthPolicies: baseAuth,
          baselineRateLimitPolicies: baseRl,
          candidateVersionId: 'v2',
          candidateDigest: 'b'.repeat(64),
          candidateSnapshot: baseSnap,
          candidateAuthPolicies: baseAuth,
          candidateRateLimitPolicies: {
            'payments-rl': { ...baseRl['payments-rl'], capacity: 10_000 },
          },
          fixtureSuiteVersionId: 'f1',
          fixtureSuiteDigest: 'f'.repeat(64),
          fixtureSuite: fixtures,
        }),
    },
    {
      name: 'fail-mode-weakened',
      expectFlagged: true,
      run: () =>
        runPolicyImpactPreview({
          tenantId: 't',
          baselineVersionId: 'v1',
          baselineDigest: baseSnap.digest,
          baselineSnapshot: baseSnap,
          baselineAuthPolicies: baseAuth,
          baselineRateLimitPolicies: baseRl,
          candidateVersionId: 'v2',
          candidateDigest: 'b'.repeat(64),
          candidateSnapshot: baseSnap,
          candidateAuthPolicies: baseAuth,
          candidateRateLimitPolicies: {
            'payments-rl': {
              ...baseRl['payments-rl'],
              failureMode: RateLimitFailureMode.FAIL_OPEN,
            },
          },
          fixtureSuiteVersionId: 'f1',
          fixtureSuiteDigest: 'f'.repeat(64),
          fixtureSuite: fixtures,
        }),
    },
    {
      name: 'unsafe-retry',
      expectFlagged: true,
      run: () =>
        runPolicyImpactPreview({
          tenantId: 't',
          baselineVersionId: 'v1',
          baselineDigest: baseSnap.digest,
          baselineSnapshot: baseSnap,
          baselineAuthPolicies: baseAuth,
          baselineResiliencePools: baseRes,
          candidateVersionId: 'v2',
          candidateDigest: 'b'.repeat(64),
          candidateSnapshot: baseSnap,
          candidateAuthPolicies: baseAuth,
          candidateResiliencePools: {
            'payments-pool': {
              ...baseRes['payments-pool'],
              retryMaxAttempts: 3,
              retryAllowNonIdempotent: true,
            },
          },
          fixtureSuiteVersionId: 'f1',
          fixtureSuiteDigest: 'f'.repeat(64),
          fixtureSuite: fixtures,
        }),
    },
    {
      name: 'route-shadowed',
      expectFlagged: true,
      run: () => {
        const s2 = compilePolicySnapshot({
          ...baseCfg,
          routes: [
            ...baseCfg.routes,
            {
              id: 'shadow',
              name: 'Shadow',
              enabled: true,
              methods: ['GET'],
              host: 'api.gateforge.local',
              matchType: 'exact',
              pathPattern: '/api/orders',
              priority: 200,
              upstreamId: 'payments-pool',
              policyRefs: { auth: 'orders-auth' },
            },
          ],
        });
        return runPolicyImpactPreview({
          tenantId: 't',
          baselineVersionId: 'v1',
          baselineDigest: baseSnap.digest,
          baselineSnapshot: baseSnap,
          baselineAuthPolicies: baseAuth,
          candidateVersionId: 'v2',
          candidateDigest: s2.digest,
          candidateSnapshot: s2,
          candidateAuthPolicies: baseAuth,
          fixtureSuiteVersionId: 'f1',
          fixtureSuiteDigest: 'f'.repeat(64),
          fixtureSuite: fixtures,
        });
      },
    },
    {
      name: 'safe-new-route',
      expectFlagged: false,
      run: () => {
        const s2 = compilePolicySnapshot({
          ...baseCfg,
          routes: [
            ...baseCfg.routes,
            {
              id: 'info',
              name: 'Info',
              enabled: true,
              methods: ['GET'],
              host: 'api.gateforge.local',
              matchType: 'exact',
              pathPattern: '/api/info',
              priority: 100,
              upstreamId: 'orders-pool',
              policyRefs: {},
            },
          ],
        });
        return runPolicyImpactPreview({
          tenantId: 't',
          baselineVersionId: 'v1',
          baselineDigest: baseSnap.digest,
          baselineSnapshot: baseSnap,
          baselineAuthPolicies: baseAuth,
          baselineRateLimitPolicies: baseRl,
          baselineResiliencePools: baseRes,
          candidateVersionId: 'v2',
          candidateDigest: s2.digest,
          candidateSnapshot: s2,
          candidateAuthPolicies: baseAuth,
          candidateRateLimitPolicies: baseRl,
          candidateResiliencePools: baseRes,
          fixtureSuiteVersionId: 'f1',
          fixtureSuiteDigest: 'f'.repeat(64),
          fixtureSuite: fixtures,
        });
      },
    },
    {
      name: 'safe-approved-quota',
      expectFlagged: false,
      run: () =>
        runPolicyImpactPreview({
          tenantId: 't',
          baselineVersionId: 'v1',
          baselineDigest: baseSnap.digest,
          baselineSnapshot: baseSnap,
          baselineAuthPolicies: baseAuth,
          baselineRateLimitPolicies: baseRl,
          baselineResiliencePools: baseRes,
          candidateVersionId: 'v2',
          candidateDigest: 'b'.repeat(64),
          candidateSnapshot: baseSnap,
          candidateAuthPolicies: baseAuth,
          candidateRateLimitPolicies: {
            'payments-rl': { ...baseRl['payments-rl'], capacity: 200 },
          },
          candidateResiliencePools: baseRes,
          approvedIncreasePolicyIds: ['payments-rl'],
          fixtureSuiteVersionId: 'f1',
          fixtureSuiteDigest: 'f'.repeat(64),
          fixtureSuite: fixtures,
        }),
    },
  ];

  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  let upstreamRequests = 0;
  let redisMutations = 0;
  const t0 = performance.now();
  const details = cases.map((c) => {
    const out = c.run();
    const flagged = out.verdict !== 'ELIGIBLE';
    if (c.expectFlagged && flagged) tp++;
    else if (!c.expectFlagged && flagged) fp++;
    else if (c.expectFlagged && !flagged) fn++;
    else tn++;
    upstreamRequests += out.sideEffects.upstreamRequests;
    redisMutations += out.sideEffects.redisMutations;
    return {
      name: c.name,
      expectFlagged: c.expectFlagged,
      verdict: out.verdict,
      findings: out.findings.length,
    };
  });
  const totalMs = Number((performance.now() - t0).toFixed(2));
  const precision = tp + fp === 0 ? null : Number((tp / (tp + fp)).toFixed(3));
  const recall = tp + fn === 0 ? null : Number((tp / (tp + fn)).toFixed(3));
  return { tp, fp, fn, tn, precision, recall, totalMs, upstreamRequests, redisMutations, details };
}

async function main() {
  // Warm-up
  await runHttpLoad([`${GW1}/users`, `${GW2}/orders`], 50, 10);

  const singleRuns = [];
  const dualRuns = [];
  for (let i = 0; i < 3; i++) {
    singleRuns.push(await runHttpLoad([`${GW1}/users`], 500, 25));
    dualRuns.push(await runHttpLoad([`${GW1}/users`, `${GW2}/orders`], 500, 25));
  }
  const avg = (/** @type {Array<{ rps: number }>} */ arr) =>
    Math.round(arr.reduce((s, r) => s + r.rps, 0) / arr.length);
  const singleAvgRps = avg(singleRuns);
  const dualAvgRps = avg(dualRuns);
  const scalingFactor = Number((dualAvgRps / singleAvgRps).toFixed(2));

  let containerStats = '';
  try {
    const { stdout } = await execFileAsync('docker', [
      'stats',
      '--no-stream',
      '--format',
      '{{.Name}}\tCPU={{.CPUPerc}}\tMEM={{.MemUsage}}',
      'gateforge-gateway-1-1',
      'gateforge-gateway-2-1',
      'gateforge-control-api-1',
    ]);
    containerStats = stdout.trim();
  } catch {
    containerStats = 'unavailable';
  }

  const safety = runSafetyDatasetBenchmark();

  const report = {
    timestamp: new Date().toISOString(),
    environment: { nodeVersion: process.version, platform: process.platform, arch: process.arch },
    httpScalability: { singleRuns, dualRuns, singleAvgRps, dualAvgRps, scalingFactor },
    containerStats,
    policySafetyDataset: safety,
    competitorStatus: {
      kong: 'NOT_EXECUTED (deferred — requires separate container image benchmark)',
      apisix: 'NOT_EXECUTED (deferred — requires separate container image benchmark)',
      envoy: 'NOT_EXECUTED (deferred — requires separate container image benchmark)',
    },
  };

  const outDir = 'benchmarks/results/raw';
  mkdirSync(outDir, { recursive: true });
  const outPath = `${outDir}/phase12-${Date.now()}.json`;
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify(
      {
        outPath,
        singleAvgRps,
        dualAvgRps,
        scalingFactor,
        precision: safety.precision,
        recall: safety.recall,
        containerStats,
      },
      null,
      2,
    ),
  );
}

main();
