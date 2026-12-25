import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabaseClient, loadDatabaseConfig } from './client.js';
import { getMigrationStatus, migrateDown, migrateToLatest } from './migrator.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_MIGRATIONS_DIR = join(__dirname, '..', '..', '..', 'migrations');

async function main() {
  const command = process.argv[2] ?? 'status';
  const migrationFolder = process.env.MIGRATIONS_DIR ?? DEFAULT_MIGRATIONS_DIR;
  const config = loadDatabaseConfig(process.env);
  const client = createDatabaseClient({ config });

  try {
    if (command === 'up') {
      const { results } = await migrateToLatest({ db: client.db, migrationFolder });
      console.log(JSON.stringify({ action: 'up', target: client.describeTarget(), results }));
      return;
    }
    if (command === 'down') {
      const { results } = await migrateDown({ db: client.db, migrationFolder });
      console.log(JSON.stringify({ action: 'down', target: client.describeTarget(), results }));
      return;
    }
    if (command === 'status') {
      const status = await getMigrationStatus({ db: client.db, migrationFolder });
      console.log(JSON.stringify({ action: 'status', target: client.describeTarget(), ...status }));
      return;
    }
    throw new Error(`Unknown migration command "${command}". Use up, down, or status.`);
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'Migration CLI failed');
  process.exitCode = 1;
});
