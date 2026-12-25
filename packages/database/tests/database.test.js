import { describe, expect, it } from 'vitest';
import { ConfigurationError } from '@gateforge/contracts';
import { createDatabaseClient, describeDatabaseTarget, loadDatabaseConfig } from '../src/index.js';

describe('@gateforge/database', () => {
  it('validates PostgreSQL configuration and never exposes passwords in target descriptions', () => {
    const config = loadDatabaseConfig({
      PGHOST: 'pg.internal',
      PGPORT: '5433',
      PGDATABASE: 'gateforge_test',
      PGUSER: 'tester',
      PGPASSWORD: 'very-secret-password',
      PGPOOL_MAX: '8',
    });

    expect(config.PGPORT).toBe(5433);
    expect(config.PGPOOL_MAX).toBe(8);
    const description = describeDatabaseTarget(config);
    expect(description).toBe('postgresql://pg.internal:5433/gateforge_test (poolMax=8)');
    expect(description).not.toContain('very-secret-password');
  });

  it('rejects invalid pool size and ports', () => {
    expect(() => loadDatabaseConfig({ PGPOOL_MAX: '0' })).toThrow(ConfigurationError);
    expect(() => loadDatabaseConfig({ PGPORT: '99999' })).toThrow(ConfigurationError);
  });

  it('reports unavailable cleanly after close without throwing', async () => {
    const config = loadDatabaseConfig({ PGHOST: '127.0.0.1', PGPORT: '5432' });
    const client = createDatabaseClient({ config });
    await client.close();
    await client.close(); // idempotent

    const health = await client.checkHealth(100);
    expect(health.status).toBe('unavailable');
  });
});
