import Fastify from 'fastify';
import {
  AuthMode,
  applyTrustedIdentityHeaders,
  authorizeRequest,
  extractBearerToken,
} from '@gateforge/authentication';
import {
  ForbiddenError,
  Headers,
  MethodNotAllowedError,
  NotFoundError,
  RateLimitExceededError,
  ServiceStatus,
  ServiceUnavailableError,
  TimeoutError,
  UnauthorizedError,
  ValidationError,
  formatErrorResponse,
  withTimeout,
} from '@gateforge/contracts';
import { isUpstreamFailureOutcome } from '@gateforge/load-balancer';
import {
  createMetricsRegistry,
  getCorrelationId,
  registerMetricsEndpoint,
  registerRequestLogging,
} from '@gateforge/observability';
import { forwardRequest, validateIncomingHeaders } from '@gateforge/proxy';
import { RequestDeadline, computeRetryBackoffMs, isRetryEligible } from '@gateforge/resilience';
import { canonicalizeRequestTarget, matchRoute, normalizeHost } from '@gateforge/routing';

/**
 * @typedef {object} GatewayAuthOptions
 * @property {Readonly<Record<string, import('@gateforge/authentication').RouteAuthPolicy>>} policies
 * @property {{ verifyToken: (token: string | null) => Promise<Readonly<import('@gateforge/authentication').AuthContext>> }} [jwtVerifier]
 * @property {{ verifyKey: (headerValue: string | string[] | undefined) => Promise<Readonly<import('@gateforge/authentication').AuthContext>> }} [apiKeyService]
 */

/**
 * Optional Phase 5/6.1 runtime load-balancing and resilience integration.
 * @typedef {object} GatewayPoolRuntime
 * @property {(upstreamId: string) => import('@gateforge/load-balancer').UpstreamPoolSelector | undefined} getSelector
 * @property {import('@gateforge/load-balancer').InstanceHealthTracker} healthTracker
 * @property {(instanceId: string) => import('@gateforge/resilience').CircuitBreaker} getBreaker
 * @property {import('@gateforge/load-balancer').ActiveHealthChecker} [healthChecker]
 * @property {number} [maxAttempts]
 * @property {number} [initialBackoffMs]
 * @property {number} [maxBackoffMs]
 * @property {boolean} [retryEnabled]
 */

/**
 * @typedef {object} GatewayAppOptions
 * @property {import('@gateforge/contracts').GatewayEnv} config
 * @property {import('@gateforge/observability').Logger} logger
 * @property {Pick<import('@gateforge/redis').RedisManager, 'checkHealth' | 'close'>} redis
 * @property {import('@gateforge/routing').SnapshotManager} [snapshotManager]
 * @property {import('@gateforge/proxy').UpstreamPoolRegistry} [upstreamRegistry]
 * @property {GatewayAuthOptions} [auth]
 * @property {ReturnType<typeof import('@gateforge/rate-limiter').createRateLimiter>} [rateLimiter]
 * @property {GatewayPoolRuntime} [poolRuntime]
 */

/**
 * @typedef {object} GatewayAppHandle
 * @property {import('fastify').FastifyInstance} app
 * @property {() => boolean} isShuttingDown
 * @property {() => void} markShuttingDown
 * @property {() => Promise<void>} shutdown
 */

/**
 * Create the GateForge data-plane Fastify application.
 * Note: The gateway NEVER depends on or queries PostgreSQL during request handling.
 * @param {GatewayAppOptions} options
 * @returns {GatewayAppHandle}
 */
export function createGatewayApp({
  config,
  logger,
  redis,
  snapshotManager,
  upstreamRegistry,
  auth,
  rateLimiter,
  poolRuntime,
}) {
  const app = Fastify({
    logger: false,
    bodyLimit: 50 * 1024 * 1024, // per-route streaming limit enforced inside @gateforge/proxy
  });

  let shuttingDown = false;
  /** @type {Promise<void> | null} */
  let shutdownPromise = null;

  registerRequestLogging(app, logger);
  const metrics = createMetricsRegistry({ service: 'gateway' });
  registerMetricsEndpoint(app, metrics);

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header(Headers.INSTANCE_ID, config.GATEWAY_INSTANCE_ID);
    return payload;
  });

  app.setErrorHandler((error, request, reply) => {
    const correlationId = getCorrelationId(request);
    if (error instanceof MethodNotAllowedError) {
      reply.header('allow', error.allowedMethods.join(', '));
    }
    if (error instanceof RateLimitExceededError) {
      reply.header('retry-after', String(Math.max(1, Math.ceil(error.retryAfterMs / 1000))));
      reply.header('x-ratelimit-limit', String(error.limit));
      reply.header('x-ratelimit-remaining', String(Math.max(0, error.remaining)));
      reply.header('x-ratelimit-reset', String(Math.ceil(Math.max(0, error.resetAfterMs) / 1000)));
    }
    const { statusCode, body } = formatErrorResponse(error, correlationId);
    if (statusCode >= 500) {
      logger.error({ err: error, correlationId, statusCode }, 'unhandled gateway error');
    }
    return reply.code(statusCode).send(body);
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send({
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found.',
        correlationId: getCorrelationId(request),
      },
    });
  });

  app.get('/health/live', async (_request, reply) => {
    /** @type {import('@gateforge/contracts').HealthResponse} */
    const body = {
      status: ServiceStatus.OK,
      service: 'gateway',
      instanceId: config.GATEWAY_INSTANCE_ID,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Number(process.uptime().toFixed(3)),
    };
    return reply.code(200).send(body);
  });

  app.get('/health/ready', async (_request, reply) => {
    if (shuttingDown) {
      /** @type {import('@gateforge/contracts').HealthResponse} */
      const body = {
        status: ServiceStatus.UNAVAILABLE,
        service: 'gateway',
        instanceId: config.GATEWAY_INSTANCE_ID,
        timestamp: new Date().toISOString(),
        uptimeSeconds: Number(process.uptime().toFixed(3)),
        checks: {
          lifecycle: {
            status: ServiceStatus.UNAVAILABLE,
            latencyMs: 0,
            error: 'Shutting down',
          },
        },
      };
      return reply.code(503).send(body);
    }

    const redisCheck = await redis.checkHealth(config.HEALTHCHECK_TIMEOUT_MS);
    const ready = redisCheck.status === ServiceStatus.OK;

    /** @type {import('@gateforge/contracts').HealthResponse} */
    const body = {
      status: ready ? ServiceStatus.OK : ServiceStatus.UNAVAILABLE,
      service: 'gateway',
      instanceId: config.GATEWAY_INSTANCE_ID,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Number(process.uptime().toFixed(3)),
      checks: {
        redis: redisCheck,
      },
    };
    return reply.code(ready ? 200 : 503).send(body);
  });

  if (snapshotManager && upstreamRegistry) {
    app.register(async (proxyScope) => {
      // Pass raw streams straight through to Undici without JSON parsing or buffering.
      proxyScope.removeAllContentTypeParsers();
      proxyScope.addContentTypeParser('*', (_req, payload, done) => {
        done(null, payload);
      });

      /**
       * @param {import('fastify').FastifyRequest} request
       * @param {import('fastify').FastifyReply} reply
       */
      const handleProxy = async (request, reply) => {
        if (shuttingDown) {
          throw new ServiceUnavailableError('Gateway is shutting down.');
        }

        // Pin one immutable snapshot for the full lifetime of this request.
        const snapshot = snapshotManager.getCurrent();
        if (!snapshot) {
          throw new ServiceUnavailableError('Gateway routing snapshot is not loaded.');
        }

        validateIncomingHeaders(request.raw.headers);

        const host = normalizeHost(request.raw.headers.host);
        if (host === null) {
          throw new ValidationError('Invalid or missing Host header.');
        }

        const rawTarget = request.raw.url ?? '';
        const target = canonicalizeRequestTarget(rawTarget);
        if (!target.ok) {
          throw new ValidationError(`Rejected request target (${target.reason}).`);
        }

        const match = matchRoute(snapshot.routeIndex, {
          host,
          method: request.method,
          canonicalPath: target.canonicalPath,
        });

        if (match.kind === 'not_found') {
          throw new NotFoundError('Route not found.');
        }
        if (match.kind === 'method_not_allowed') {
          throw new MethodNotAllowedError(match.allowedMethods);
        }

        const upstream = snapshot.upstreamsById.get(match.route.upstreamId);
        if (!upstream || !upstream.enabled) {
          throw new ServiceUnavailableError('No available upstream for matched route.');
        }

        /** @type {Readonly<import('@gateforge/authentication').AuthContext> | null} */
        let verifiedAuthContext = null;
        /** @type {Record<string, string>} */
        const trustedIdentityHeaders = {};
        if (auth) {
          const authPolicyRef = match.route.policyRefs.auth;
          const policy = authPolicyRef ? auth.policies[authPolicyRef] : undefined;
          if (!policy) {
            throw new ForbiddenError('Missing required route authorization policy.');
          }

          /** @type {Readonly<import('@gateforge/authentication').AuthContext> | null} */
          let authContext = null;
          if (policy.mode !== AuthMode.PUBLIC) {
            const bearer = extractBearerToken(request.raw.headers.authorization);
            const apiKeyHeader = request.raw.headers['x-api-key'];

            if (policy.mode === AuthMode.JWT) {
              if (!auth.jwtVerifier) {
                throw new UnauthorizedError('JWT authentication is not configured.');
              }
              authContext = await auth.jwtVerifier.verifyToken(bearer);
            } else if (policy.mode === AuthMode.API_KEY) {
              if (!auth.apiKeyService) {
                throw new UnauthorizedError('API key authentication is not configured.');
              }
              authContext = await auth.apiKeyService.verifyKey(apiKeyHeader);
            } else if (policy.mode === AuthMode.JWT_OR_API_KEY) {
              if (bearer && auth.jwtVerifier) {
                authContext = await auth.jwtVerifier.verifyToken(bearer);
              } else if (apiKeyHeader !== undefined && auth.apiKeyService) {
                authContext = await auth.apiKeyService.verifyKey(apiKeyHeader);
              } else {
                throw new UnauthorizedError('Authentication required.');
              }
            }
          }

          const authz = authorizeRequest(policy, authContext);
          if (authz.decision !== 'ALLOW') {
            if (authz.statusCode === 401) {
              throw new UnauthorizedError('Authentication required.');
            }
            throw new ForbiddenError('Access denied.');
          }

          const injected = applyTrustedIdentityHeaders({}, authContext, policy.forwardedHeaders);
          for (const [k, v] of Object.entries(injected)) {
            if (typeof v === 'string') {
              trustedIdentityHeaders[k] = v;
            }
          }
          verifiedAuthContext = authContext;
        }

        /** @type {Record<string, string>} */
        let rateLimitHeaders = {};
        if (match.route.policyRefs.rateLimit) {
          if (!rateLimiter) {
            throw new ServiceUnavailableError(
              'Rate limiter is required for this route but unavailable.',
            );
          }
          const rlResult = await rateLimiter.checkRequest({
            policyId: match.route.policyRefs.rateLimit,
            routeId: match.route.id,
            tenantId: verifiedAuthContext?.tenantId ?? null,
            userId: verifiedAuthContext?.userId ?? null,
            credentialId: verifiedAuthContext?.credentialId ?? null,
            clientIp: snapshot.defaults.trustProxyHeaders
              ? request.ip
              : request.socket.remoteAddress,
          });
          rateLimitHeaders = rlResult.headers;
        }

        const clientAbort = new AbortController();
        const onClientClose = () => {
          if (!reply.raw.writableEnded) {
            clientAbort.abort(new Error('Client disconnected'));
          }
        };
        reply.raw.once('close', onClientClose);

        const correlationId = getCorrelationId(request) ?? '';
        const selector = poolRuntime?.getSelector(match.route.upstreamId);
        const totalTimeoutMs =
          match.route.timeoutMs ?? upstream.timeoutMs ?? snapshot.defaults.requestTimeoutMs;
        const deadline = new RequestDeadline(totalTimeoutMs);
        const retryEnabled = Boolean(poolRuntime?.retryEnabled);
        const maxAttempts = retryEnabled ? Math.max(1, poolRuntime?.maxAttempts ?? 2) : 1;
        const bodyReplayable =
          request.method.toUpperCase() === 'GET' ||
          request.method.toUpperCase() === 'HEAD' ||
          request.method.toUpperCase() === 'OPTIONS';

        /** @type {Set<string>} */
        const attemptedIds = new Set();
        /** @type {unknown} */
        let lastError;

        try {
          for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
            if (deadline.isExpired()) {
              throw new TimeoutError('Overall request deadline exceeded.');
            }
            if (clientAbort.signal.aborted) {
              throw new ServiceUnavailableError('Client disconnected.');
            }

            let targetUpstream = upstream;
            let selectedInstanceId = upstream.id;
            /** @type {{ isHalfOpen: boolean } | null} */
            let breakerPermit = null;
            /** @type {import('@gateforge/resilience').CircuitBreaker | null} */
            let breaker = null;

            if (selector && poolRuntime) {
              const picked = selector.select(attemptedIds);
              if (!picked) {
                throw new ServiceUnavailableError(
                  `No healthy upstream instances available for pool "${match.route.upstreamId}".`,
                );
              }
              selectedInstanceId = picked.id;
              attemptedIds.add(picked.id);
              breaker = poolRuntime.getBreaker(picked.id);
              breakerPermit = breaker.acquire();
              if (!breakerPermit) {
                if (attempt < maxAttempts) {
                  continue;
                }
                throw new ServiceUnavailableError(
                  `Circuit breaker open for upstream "${picked.id}".`,
                );
              }
              targetUpstream = {
                ...upstream,
                id: `${upstream.id}:${picked.id}`,
                baseUrl: picked.origin,
                timeoutMs: Math.max(1, deadline.remainingMs()),
              };
            } else {
              targetUpstream = {
                ...upstream,
                timeoutMs: Math.max(1, deadline.remainingMs()),
              };
            }

            try {
              const result = await forwardRequest({
                registry: upstreamRegistry,
                upstream: targetUpstream,
                route: {
                  ...match.route,
                  timeoutMs: Math.max(1, deadline.remainingMs()),
                },
                defaults: snapshot.defaults,
                method: request.method,
                canonicalPath: target.canonicalPath,
                queryString: target.queryString,
                rawHeaders: request.raw.headers,
                bodyStream: request.raw,
                correlationId,
                clientIp: request.ip,
                protocol: request.protocol,
                trustedIdentityHeaders,
                clientAbortSignal: clientAbort.signal,
              });

              const failedStatus = isUpstreamFailureOutcome({
                statusCode: result.statusCode,
                clientAborted: clientAbort.signal.aborted,
              });

              if (failedStatus && poolRuntime) {
                poolRuntime.healthTracker.recordFailure(selectedInstanceId, 'passive');
                if (breaker && breakerPermit) {
                  breaker.recordFailure(breakerPermit);
                }
                const eligibility = isRetryEligible({
                  enabled: retryEnabled,
                  attempt,
                  maxAttempts,
                  method: request.method,
                  allowNonIdempotent: false,
                  bodyReplayable,
                  responseStarted: false,
                  clientAborted: clientAbort.signal.aborted,
                  remainingDeadlineMs: deadline.remainingMs(),
                  statusCode: result.statusCode,
                });
                if (eligibility.eligible) {
                  result.cleanup();
                  result.body.on('error', () => {});
                  result.body.destroy();
                  const waitMs = computeRetryBackoffMs({
                    attempt: attempt - 1,
                    initialBackoffMs: poolRuntime.initialBackoffMs ?? 20,
                    maxBackoffMs: poolRuntime.maxBackoffMs ?? 200,
                    remainingDeadlineMs: deadline.remainingMs(),
                  });
                  if (waitMs > 0) {
                    await new Promise((r) => setTimeout(r, waitMs));
                  }
                  continue;
                }
              } else if (poolRuntime) {
                poolRuntime.healthTracker.recordSuccess(selectedInstanceId, 'passive');
                if (breaker && breakerPermit) {
                  breaker.recordSuccess(breakerPermit);
                }
              }

              reply.raw.once('close', () => {
                result.cleanup();
                if (!result.body.destroyed) {
                  result.body.on('error', () => {});
                  result.body.destroy();
                }
                reply.raw.removeListener('close', onClientClose);
              });

              for (const [key, value] of Object.entries(result.headers)) {
                reply.header(key, value);
              }
              for (const [key, value] of Object.entries(rateLimitHeaders)) {
                reply.header(key, value);
              }
              reply.header(Headers.CORRELATION_ID, correlationId);
              reply.header('x-gateforge-config-version', snapshot.version);

              return reply.code(result.statusCode).send(result.body);
            } catch (err) {
              lastError = err;
              if (poolRuntime && !clientAbort.signal.aborted) {
                poolRuntime.healthTracker.recordFailure(selectedInstanceId, 'passive');
                if (breaker && breakerPermit) {
                  breaker.recordFailure(breakerPermit);
                }
              } else if (breaker && breakerPermit) {
                // Always release half-open probe reservation on client abort
                breaker.recordFailure(breakerPermit);
              }

              const errorCode =
                err !== null &&
                typeof err === 'object' &&
                'code' in err &&
                typeof err.code === 'string'
                  ? err.code
                  : undefined;
              const statusCode =
                err !== null &&
                typeof err === 'object' &&
                'statusCode' in err &&
                typeof err.statusCode === 'number'
                  ? err.statusCode
                  : undefined;

              const eligibility = isRetryEligible({
                enabled: retryEnabled,
                attempt,
                maxAttempts,
                method: request.method,
                allowNonIdempotent: false,
                bodyReplayable,
                responseStarted: false,
                clientAborted: clientAbort.signal.aborted,
                remainingDeadlineMs: deadline.remainingMs(),
                statusCode,
                errorCode,
              });
              if (!eligibility.eligible) {
                throw err;
              }
              const waitMs = computeRetryBackoffMs({
                attempt: attempt - 1,
                initialBackoffMs: poolRuntime?.initialBackoffMs ?? 20,
                maxBackoffMs: poolRuntime?.maxBackoffMs ?? 200,
                remainingDeadlineMs: deadline.remainingMs(),
              });
              if (waitMs > 0) {
                await new Promise((r) => setTimeout(r, waitMs));
              }
            }
          }
          throw lastError ?? new ServiceUnavailableError('Upstream request failed after retries.');
        } catch (err) {
          reply.raw.removeListener('close', onClientClose);
          throw err;
        }
      };

      proxyScope.route({
        method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'],
        url: '/*',
        handler: handleProxy,
      });
    });
  }

  /**
   * Flip readiness to unavailable first, then close Fastify, Undici pools, and Redis within timeout.
   * Safe to invoke multiple times.
   * @returns {Promise<void>}
   */
  function shutdown() {
    if (shutdownPromise) {
      return shutdownPromise;
    }
    shuttingDown = true;
    shutdownPromise = withTimeout(
      async () => {
        logger.info('gateway shutdown started');
        poolRuntime?.healthChecker?.stop();
        await app.close();
        await Promise.all([redis.close(), upstreamRegistry?.close() ?? Promise.resolve()]);
        logger.info('gateway shutdown complete');
      },
      config.SHUTDOWN_TIMEOUT_MS,
      'gateway shutdown',
    );
    return shutdownPromise;
  }

  return {
    app,
    isShuttingDown: () => shuttingDown,
    markShuttingDown: () => {
      shuttingDown = true;
    },
    shutdown,
  };
}
