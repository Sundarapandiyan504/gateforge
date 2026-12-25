import { z } from 'zod';

export const MAX_FIXTURES_PER_SUITE = 10_000;
export const MAX_FIXTURE_HEADER_COUNT = 20;

const safeHeaderMapSchema = z
  .record(z.string().min(1).max(64), z.string().max(256))
  .refine((headers) => Object.keys(headers).length <= MAX_FIXTURE_HEADER_COUNT, {
    message: `At most ${MAX_FIXTURE_HEADER_COUNT} headers permitted per fixture.`,
  })
  .default({});

export const fixtureIdentitySchema = z
  .object({
    authenticated: z.boolean().default(false),
    authenticationType: z.enum(['JWT', 'API_KEY']).default('JWT'),
    principalId: z.string().min(1).max(128).optional(),
    userId: z.string().min(1).max(128).optional(),
    tenantId: z.string().min(1).max(64).default('tenant-default'),
    credentialId: z.string().min(1).max(128).optional(),
    roles: z.array(z.string().min(1).max(64)).max(50).default([]),
    scopes: z.array(z.string().min(1).max(64)).max(50).default([]),
  })
  .strict();

export const requestFixtureSchema = z
  .object({
    id: z.string().min(1).max(128),
    description: z.string().min(1).max(512),
    request: z
      .object({
        method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']),
        host: z.string().min(1).max(253).default('api.gateforge.local'),
        path: z.string().min(1).max(1024),
        query: z.record(z.string().min(1).max(64), z.string().max(256)).default({}),
        headers: safeHeaderMapSchema,
        replayable: z.boolean().default(true),
      })
      .strict(),
    identity: fixtureIdentitySchema.default({
      authenticated: false,
      authenticationType: 'JWT',
      tenantId: 'tenant-default',
      roles: [],
      scopes: [],
    }),
    rateLimitState: z
      .object({
        remainingTokens: z.number().min(0).optional(),
        elapsedMs: z.number().min(0).default(0),
        redisAvailable: z.boolean().default(true),
      })
      .strict()
      .optional(),
    expected: z
      .object({
        allowed: z.boolean().optional(),
        statusCode: z.number().int().min(100).max(599).optional(),
        routeId: z.string().min(1).max(128).nullable().optional(),
        upstreamId: z.string().min(1).max(128).nullable().optional(),
        rateLimitDecision: z.enum(['ALLOW', 'DENY', 'UNAVAILABLE', 'NOT_APPLICABLE']).optional(),
      })
      .strict()
      .optional(),
    mandatory: z.boolean().default(false),
    tags: z.array(z.string().min(1).max(64)).max(20).default([]),
  })
  .strict();

export const fixtureSuiteSchema = z
  .object({
    name: z.string().min(1).max(128),
    version: z.string().min(1).max(64).default('1.0.0'),
    fixtures: z.array(requestFixtureSchema).max(MAX_FIXTURES_PER_SUITE),
  })
  .strict();

/** @typedef {z.infer<typeof requestFixtureSchema>} RequestFixture */
/** @typedef {z.infer<typeof fixtureSuiteSchema>} FixtureSuite */

/**
 * Validate a fixture suite for schema compliance, duplicate IDs, and bounded counts.
 * Returns normalized fixtures sorted deterministically by ID.
 * @param {unknown} raw
 * @param {{ sensitiveRoutePaths?: string[], requireSecurityCoverage?: boolean }} [options]
 * @returns {{
 *   valid: boolean,
 *   suite: FixtureSuite | null,
 *   errors: string[],
 *   coverageGaps: string[],
 * }}
 */
export function validateFixtureSuite(raw, options = {}) {
  const parsed = fixtureSuiteSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      valid: false,
      suite: null,
      errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'suite'}: ${i.message}`),
      coverageGaps: [],
    };
  }

  const seen = new Set();
  /** @type {string[]} */
  const errors = [];
  for (const fixture of parsed.data.fixtures) {
    if (seen.has(fixture.id)) {
      errors.push(`Duplicate fixture id "${fixture.id}".`);
    }
    seen.add(fixture.id);
  }

  if (parsed.data.fixtures.length === 0) {
    errors.push('Fixture suite must contain at least one fixture.');
  }

  /** @type {string[]} */
  const coverageGaps = [];
  const sensitivePaths = options.sensitiveRoutePaths ?? [];
  if (options.requireSecurityCoverage !== false && sensitivePaths.length > 0) {
    for (const pathPrefix of sensitivePaths) {
      const hasNegativeSecurityFixture = parsed.data.fixtures.some(
        (f) =>
          (f.request.path === pathPrefix || f.request.path.startsWith(`${pathPrefix}/`)) &&
          (!f.identity.authenticated || f.tags.includes('security')),
      );
      if (!hasNegativeSecurityFixture) {
        coverageGaps.push(
          `Sensitive route "${pathPrefix}" lacks an unauthenticated or security-tagged fixture.`,
        );
      }
    }
  }

  const sortedFixtures = [...parsed.data.fixtures].sort((a, b) => a.id.localeCompare(b.id));
  return {
    valid: errors.length === 0,
    suite: { ...parsed.data, fixtures: sortedFixtures },
    errors,
    coverageGaps,
  };
}
