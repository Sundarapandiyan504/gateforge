import { describe, expect, it } from 'vitest';
import {
  createBoundedTraceExporter,
  createMetricsRegistry,
  createTraceContext,
  formatTraceparent,
  parseTraceparent,
  toStatusClass,
} from '../src/index.js';

describe('Phase 9 Prometheus metrics & W3C trace propagation', () => {
  it('creates isolated per-instance registries without duplicate registration errors', async () => {
    const m1 = createMetricsRegistry({ service: 'gateway', collectDefaults: false });
    const m2 = createMetricsRegistry({ service: 'control-api', collectDefaults: false });

    m1.httpRequestsTotal.inc({ method: 'GET', status_class: toStatusClass(200) });
    m1.httpRequestsTotal.inc({ method: 'POST', status_class: toStatusClass(429) });
    m1.httpRequestDurationSeconds.observe({ method: 'GET', status_class: '2xx' }, 0.012);
    m1.previewRunsTotal.inc({ verdict: 'BLOCKED' });
    m1.activationCommitsTotal.inc({ operation_type: 'ACTIVATE' });
    m2.httpRequestsTotal.inc({ method: 'GET', status_class: toStatusClass(503) });

    const out1 = await m1.registry.metrics();
    const out2 = await m2.registry.metrics();

    expect(out1).toContain('gateforge_http_requests_total');
    expect(out1).toContain('service="gateway"');
    expect(out1).toContain('gateforge_preview_runs_total');
    expect(out1).toContain('verdict="BLOCKED"');
    expect(out2).toContain('service="control-api"');
    expect(out2).toContain('status_class="5xx"');
  });

  it('parses, creates, and formats valid W3C traceparent headers safely', () => {
    const ctx = createTraceContext(null, 1);
    const header = formatTraceparent(ctx);
    const parsed = parseTraceparent(header);
    expect(parsed).toEqual(ctx);

    const child = createTraceContext(parsed, 1);
    expect(child.traceId).toBe(ctx.traceId);
    expect(child.spanId).not.toBe(ctx.spanId);

    expect(parseTraceparent('invalid')).toBeNull();
    expect(parseTraceparent(`00-${'0'.repeat(32)}-${'0'.repeat(16)}-01`)).toBeNull();
  });

  it('drops spans safely when queue is full or Jaeger endpoint is unreachable', async () => {
    const exporter = createBoundedTraceExporter({
      endpoint: 'http://127.0.0.1:1/v1/traces',
      serviceName: 'gateforge-test',
      maxQueueSize: 2,
      timeoutMs: 100,
    });
    const base = {
      name: 'GET /orders',
      traceId: 'a'.repeat(32),
      spanId: 'b'.repeat(16),
      startTimeMs: Date.now(),
      endTimeMs: Date.now() + 5,
    };
    exporter.enqueue(base);
    exporter.enqueue(base);
    exporter.enqueue(base); // dropped

    expect(exporter.getStats().droppedSpans).toBe(1);
    const flushed = await exporter.flush();
    expect(flushed.exported).toBe(0);
    expect(flushed.failed).toBe(2);
    expect(exporter.getStats().queued).toBe(0);
  });
});
