import type { INestApplication } from '@nestjs/common';
import { startFakeProvider } from '../../fake-provider/server.js';
import type { FakeProvider } from '../../fake-provider/server.js';
import { TEST_PROVIDER } from './test-provider.js';

/** The fake provider, sending its webhooks to an app that already listens. */
export async function startTestProvider(
  app: INestApplication,
): Promise<FakeProvider> {
  return startFakeProvider({
    ...TEST_PROVIDER,
    webhookUrl: `${await app.getUrl()}/webhooks/payments`,
    webhookRetryMs: 50,
  });
}
