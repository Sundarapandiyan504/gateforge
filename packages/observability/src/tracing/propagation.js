import { randomBytes } from 'node:crypto';

const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

/**
 * @typedef {object} TraceContext
 * @property {string} traceId
 * @property {string} spanId
 * @property {string} traceFlags
 */

/**
 * Parse a W3C `traceparent` header safely. Returns null on malformed input.
 * Never treated as authenticated identity.
 * @param {string | string[] | undefined} header
 * @returns {TraceContext | null}
 */
export function parseTraceparent(header) {
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string') {
    return null;
  }
  const match = TRACEPARENT_RE.exec(value.trim().toLowerCase());
  if (!match) {
    return null;
  }
  if (match[1] === '0'.repeat(32) || match[2] === '0'.repeat(16)) {
    return null;
  }
  return {
    traceId: match[1],
    spanId: match[2],
    traceFlags: match[3],
  };
}

/**
 * Generate a new W3C trace context or child span context preserving traceId.
 * @param {TraceContext | null} [parent]
 * @param {number} [sampleRate]
 * @returns {TraceContext}
 */
export function createTraceContext(parent = null, sampleRate = 1) {
  const traceId = parent?.traceId ?? randomBytes(16).toString('hex');
  const spanId = randomBytes(8).toString('hex');
  const sampled = parent ? parent.traceFlags === '01' : Math.random() < sampleRate;
  return {
    traceId,
    spanId,
    traceFlags: sampled ? '01' : '00',
  };
}

/**
 * Format a W3C `traceparent` header string.
 * @param {TraceContext} ctx
 * @returns {string}
 */
export function formatTraceparent(ctx) {
  return `00-${ctx.traceId}-${ctx.spanId}-${ctx.traceFlags}`;
}

/**
 * Bounded, failure-isolated OTLP/HTTP JSON span queue.
 * Jaeger unavailability or timeouts drop spans safely without failing requests
 * or growing memory unboundedly.
 * @param {object} options
 * @param {string} options.endpoint
 * @param {string} options.serviceName
 * @param {number} [options.maxQueueSize]
 * @param {number} [options.timeoutMs]
 */
export function createBoundedTraceExporter({
  endpoint,
  serviceName,
  maxQueueSize = 512,
  timeoutMs = 1500,
}) {
  /** @type {Array<{ name: string, traceId: string, spanId: string, parentSpanId?: string, startTimeUnixNano: string, endTimeUnixNano: string, attributes?: Array<{ key: string, value: { stringValue: string } }> }>} */
  const queue = [];
  let droppedSpans = 0;
  let exportedSpans = 0;
  let exportFailures = 0;

  /**
   * @param {{ name: string, traceId: string, spanId: string, parentSpanId?: string, startTimeMs: number, endTimeMs: number, attributes?: Record<string, string> }} span
   */
  function enqueue(span) {
    if (queue.length >= maxQueueSize) {
      droppedSpans++;
      return;
    }
    queue.push({
      name: span.name,
      traceId: span.traceId,
      spanId: span.spanId,
      parentSpanId: span.parentSpanId,
      startTimeUnixNano: `${BigInt(Math.round(span.startTimeMs)) * 1_000_000n}`,
      endTimeUnixNano: `${BigInt(Math.round(span.endTimeMs)) * 1_000_000n}`,
      attributes: span.attributes
        ? Object.entries(span.attributes).map(([key, stringValue]) => ({
            key,
            value: { stringValue },
          }))
        : undefined,
    });
  }

  async function flush() {
    if (queue.length === 0) {
      return { exported: 0, failed: 0 };
    }
    const batch = queue.splice(0, queue.length);
    const body = JSON.stringify({
      resourceSpans: [
        {
          resource: {
            attributes: [{ key: 'service.name', value: { stringValue: serviceName } }],
          },
          scopeSpans: [
            {
              scope: { name: 'gateforge-observability' },
              spans: batch,
            },
          ],
        },
      ],
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: controller.signal,
      });
      if (!res.ok) {
        exportFailures += batch.length;
        return { exported: 0, failed: batch.length };
      }
      exportedSpans += batch.length;
      return { exported: batch.length, failed: 0 };
    } catch {
      exportFailures += batch.length;
      return { exported: 0, failed: batch.length };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    enqueue,
    flush,
    getStats: () => ({
      queued: queue.length,
      exportedSpans,
      droppedSpans,
      exportFailures,
    }),
  };
}
