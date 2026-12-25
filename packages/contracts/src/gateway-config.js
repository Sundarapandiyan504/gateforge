import { createHash } from 'node:crypto';
import { z } from 'zod';
import { identifierSchema } from './schemas.js';

export const MatchType = Object.freeze({
  EXACT: 'exact',
  PARAM: 'param',
  PREFIX: 'prefix',
  WILDCARD: 'wildcard',
});

export const HttpMethod = Object.freeze({
  GET: 'GET',
  POST: 'POST',
  PUT: 'PUT',
  PATCH: 'PATCH',
  DELETE: 'DELETE',
  HEAD: 'HEAD',
  OPTIONS: 'OPTIONS',
});

export const SAFE_HTTP_METHODS = Object.freeze(
  new Set([HttpMethod.GET, HttpMethod.HEAD, HttpMethod.OPTIONS]),
);

export const httpMethodSchema = z.enum([
  HttpMethod.GET,
  HttpMethod.POST,
  HttpMethod.PUT,
  HttpMethod.PATCH,
  HttpMethod.DELETE,
  HttpMethod.HEAD,
  HttpMethod.OPTIONS,
]);

export const matchTypeSchema = z.enum([
  MatchType.EXACT,
  MatchType.PARAM,
  MatchType.PREFIX,
  MatchType.WILDCARD,
]);

export const pathRewriteSchema = z
  .object({
    stripPrefix: z.string().startsWith('/').optional(),
    replacePrefix: z.string().startsWith('/').optional(),
  })
  .strict();

export const routePolicyRefsSchema = z
  .object({
    auth: z.string().min(1).max(64).optional(),
    rateLimit: z.string().min(1).max(64).optional(),
    retry: z.string().min(1).max(64).optional(),
  })
  .strict()
  .default({});

export const upstreamConfigSchema = z
  .object({
    id: identifierSchema,
    baseUrl: z.string().url(),
    enabled: z.boolean().default(true),
    timeoutMs: z.number().int().min(50).max(120000).default(5000),
    connectTimeoutMs: z.number().int().min(50).max(30000).default(2000),
    maxConnections: z.number().int().min(1).max(512).default(32),
    keepAliveTimeoutMs: z.number().int().min(1000).max(120000).default(30000),
    allowedOrigins: z.array(z.string().min(1)).optional(),
  })
  .strict();

export const routeConfigSchema = z
  .object({
    id: identifierSchema,
    name: z.string().min(1).max(128),
    enabled: z.boolean().default(true),
    methods: z.array(httpMethodSchema).min(1),
    host: z.string().min(1).max(255).default('*'),
    matchType: matchTypeSchema,
    pathPattern: z.string().startsWith('/'),
    priority: z.number().int().min(-10000).max(10000).default(0),
    upstreamId: identifierSchema,
    pathRewrite: pathRewriteSchema.optional(),
    timeoutMs: z.number().int().min(50).max(120000).optional(),
    maxBodyBytes: z
      .number()
      .int()
      .min(1)
      .max(50 * 1024 * 1024)
      .optional(),
    policyRefs: routePolicyRefsSchema,
  })
  .strict();

export const gatewayDefaultsSchema = z
  .object({
    requestTimeoutMs: z.number().int().min(50).max(120000).default(5000),
    connectTimeoutMs: z.number().int().min(50).max(30000).default(2000),
    maxBodyBytes: z
      .number()
      .int()
      .min(1)
      .max(50 * 1024 * 1024)
      .default(1024 * 1024),
    allowedUpstreamOrigins: z.array(z.string().min(1)).default([]),
    trustProxyHeaders: z.boolean().default(false),
  })
  .strict();

export const gatewaySnapshotConfigSchema = z
  .object({
    version: z.string().min(1).max(64),
    defaults: gatewayDefaultsSchema.default({
      requestTimeoutMs: 5000,
      connectTimeoutMs: 2000,
      maxBodyBytes: 1024 * 1024,
      allowedUpstreamOrigins: [],
      trustProxyHeaders: false,
    }),
    upstreams: z.array(upstreamConfigSchema),
    routes: z.array(routeConfigSchema),
  })
  .strict();

/**
 * @typedef {z.infer<typeof httpMethodSchema>} HttpMethodName
 * @typedef {z.infer<typeof matchTypeSchema>} RouteMatchType
 * @typedef {z.infer<typeof pathRewriteSchema>} PathRewrite
 * @typedef {z.infer<typeof routePolicyRefsSchema>} RoutePolicyRefs
 * @typedef {z.infer<typeof upstreamConfigSchema>} UpstreamConfig
 * @typedef {z.infer<typeof routeConfigSchema>} RouteConfig
 * @typedef {z.infer<typeof gatewayDefaultsSchema>} GatewayDefaults
 * @typedef {z.infer<typeof gatewaySnapshotConfigSchema>} GatewaySnapshotConfig
 */

/**
 * Recursively sort object keys so JSON serialization is deterministic.
 * @param {unknown} value
 * @returns {unknown}
 */
function sortObjectKeys(value) {
  if (Array.isArray(value)) {
    return value.map(sortObjectKeys);
  }
  if (value !== null && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortObjectKeys(/** @type {Record<string, unknown>} */ (value)[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Compute a deterministic canonical SHA-256 hex digest of any JSON-serializable value.
 * @param {unknown} value
 * @returns {string}
 */
export function computeCanonicalDigest(value) {
  return createHash('sha256')
    .update(JSON.stringify(sortObjectKeys(value)))
    .digest('hex');
}
