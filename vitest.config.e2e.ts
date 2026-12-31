import { defineConfig } from 'vitest/config';
import { TEST_DATABASE_URL } from './test/support/test-database-url.js';
import { TEST_PROVIDER } from './test/support/test-provider.js';
import { TEST_REDIS_URL } from './test/support/test-redis-url.js';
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
      REDIS_URL: TEST_REDIS_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      PAYMENTS_API_URL: `http://127.0.0.1:${TEST_PROVIDER.port}`,
      PAYMENTS_API_KEY: TEST_PROVIDER.apiKey,
      PAYMENTS_WEBHOOK_SECRET: TEST_PROVIDER.webhookSecret,
      OUTBOX_RELAY: 'off',
      JOBS: 'off',
      // Not used: test apps keep their emails in memory.
      SMTP_URL: 'smtp://127.0.0.1:1',
      MAIL_FROM: 'Food Delivery <orders@example.com>',
      // Not used: test apps keep their photos in memory.
      S3_REGION: 'ap-south-1',
      S3_BUCKET: 'not-used',
      PHOTOS_URL: 'http://photos.test/bucket',
      // Tests send no telemetry, also when .env has the keys.
      OBSERVE_APP_KEY: '',
      OBSERVE_APP_SECRET: '',
    },
  },
});
