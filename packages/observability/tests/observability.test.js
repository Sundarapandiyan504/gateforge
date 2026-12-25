import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger, REDACT_PATHS } from '../src/index.js';

/**
 * @returns {{ stream: Writable, getEntries: () => Record<string, unknown>[] }}
 */
function createMemoryStream() {
  /** @type {string[]} */
  const chunks = [];
  const stream = new Writable({
    write(chunk, _encoding, cb) {
      chunks.push(chunk.toString('utf8'));
      cb();
    },
  });
  return {
    stream,
    getEntries: () =>
      chunks
        .join('')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}

describe('@gateforge/observability', () => {
  it('attaches service context and redacts sensitive fields', () => {
    const sink = createMemoryStream();
    const logger = createLogger({
      service: 'gateway',
      instanceId: 'gateway-1',
      level: 'info',
      env: 'test',
      destination: sink.stream,
    });

    logger.info(
      {
        authorization: 'Bearer super-secret-jwt',
        apiKey: 'gf_live_abc_secret',
        password: 'db-password-xyz',
        nested: {
          token: 'nested-secret',
          safe: 'visible',
        },
        headers: {
          authorization: 'Bearer hdr-secret',
          'x-api-key': 'hdr-key-secret',
        },
      },
      'test message',
    );

    const [entry] = sink.getEntries();
    expect(entry.service).toBe('gateway');
    expect(entry.instanceId).toBe('gateway-1');
    expect(entry.authorization).toBe('[REDACTED]');
    expect(entry.apiKey).toBe('[REDACTED]');
    expect(entry.password).toBe('[REDACTED]');
    expect(/** @type {Record<string, unknown>} */ (entry.nested).token).toBe('[REDACTED]');
    expect(/** @type {Record<string, unknown>} */ (entry.nested).safe).toBe('visible');
    expect(/** @type {Record<string, unknown>} */ (entry.headers).authorization).toBe('[REDACTED]');
    expect(/** @type {Record<string, unknown>} */ (entry.headers)['x-api-key']).toBe('[REDACTED]');
    expect(REDACT_PATHS.length).toBeGreaterThan(10);
  });

  it('respects configured log levels', () => {
    const sink = createMemoryStream();
    const logger = createLogger({
      service: 'control-api',
      instanceId: 'control-1',
      level: 'warn',
      destination: sink.stream,
    });

    logger.info('ignored');
    logger.warn('kept');
    const entries = sink.getEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0].msg).toBe('kept');
  });

  it('serializes Error objects safely', () => {
    const sink = createMemoryStream();
    const logger = createLogger({
      service: 'gateway',
      instanceId: 'gateway-1',
      level: 'error',
      destination: sink.stream,
    });

    logger.error({ err: new Error('boom') }, 'failed');
    const [entry] = sink.getEntries();
    expect(/** @type {{ message: string, type: string }} */ (entry.err).message).toBe('boom');
    expect(/** @type {{ message: string, type: string }} */ (entry.err).type).toBe('Error');
  });
});
