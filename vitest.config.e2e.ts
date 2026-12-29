import { defineConfig } from 'vitest/config';
import { TEST_DATABASE_URL } from './test/support/test-database-url.js';
import { TEST_JWT_SECRET } from './test/support/test-jwt-secret.js';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    globalSetup: './test/global-setup.ts',
    // All test files share one database, so they run one after another.
    fileParallelism: false,
    env: {
      APP_ENV: 'dev',
      NODE_ENV: 'test',
      DATABASE_URL: TEST_DATABASE_URL,
      JWT_SECRET: TEST_JWT_SECRET,
    },
  },
});
