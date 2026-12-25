import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['packages/*/src/**/*.js', 'apps/*/src/**/*.js', 'poc/src/**/*.js'],
      exclude: ['**/*.test.js', 'apps/*/src/index.js', 'packages/database/src/cli.js'],
    },
    projects: [
      {
        test: {
          name: 'unit',
          include: [
            'packages/*/tests/**/*.test.js',
            'apps/*/tests/**/*.test.js',
            'examples/*/tests/**/*.test.js',
            'poc/tests/**/*.test.js',
            'tests/security/**/*.test.js',
          ],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'proxy',
          include: ['tests/proxy/**/*.test.js'],
          environment: 'node',
          testTimeout: 30000,
          hookTimeout: 30000,
        },
      },
      {
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.integration.test.js'],
          environment: 'node',
          testTimeout: 60000,
          hookTimeout: 60000,
        },
      },
      {
        test: {
          name: 'e2e',
          include: ['tests/e2e/**/*.e2e.test.js'],
          environment: 'node',
          testTimeout: 30000,
          hookTimeout: 30000,
        },
      },
      {
        test: {
          name: 'concurrency',
          include: ['tests/concurrency/**/*.test.js'],
          environment: 'node',
          testTimeout: 60000,
          hookTimeout: 60000,
        },
      },
      {
        test: {
          name: 'chaos',
          include: ['tests/chaos/**/*.test.js'],
          environment: 'node',
          testTimeout: 60000,
          fileParallelism: false,
        },
      },
    ],
  },
});
