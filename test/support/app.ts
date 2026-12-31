import type { INestApplication } from '@nestjs/common';
import { PasswordHasher, TokenService } from '@nestjs/authentication';
import { ConfigService } from '@nestjs/config';
import { InMemoryMailTransport, MailTransport } from '@nestjs/mail';
import { InMemoryDisk, STORAGE_MODULE_OPTIONS } from '@nestjs/storage';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';
import { setupCors } from '../../src/config/cors.js';
import { setupLive } from '../../src/live/redis-io.adapter.js';
import { PushSender } from '../../src/push/push.sender.js';
import { InMemoryPushSender } from './push.js';

/**
 * The real app, connected to the test database. Close it after the tests.
 * Rate limits are off unless `throttle` is true, so other tests don't hit them.
 * `beforeInit` is for setup that has to happen before the app starts.
 */
export async function createTestApp({
  throttle = false,
  beforeInit,
}: {
  throttle?: boolean;
  beforeInit?: (app: INestApplication) => void;
} = {}): Promise<INestApplication<App>> {
  const builder = Test.createTestingModule({
    imports: [AppModule],
  })
    // The real cost is about 0.25 s per password: right in production, slow here.
    .overrideProvider(PasswordHasher)
    .useValue(new PasswordHasher({ logN: 10 }))
    .overrideProvider(MailTransport)
    .useValue(new InMemoryMailTransport())
    .overrideProvider(PushSender)
    .useValue(new InMemoryPushSender())
    .overrideProvider(STORAGE_MODULE_OPTIONS)
    .useValue({
      disks: {
        photos: new InMemoryDisk({ publicUrl: process.env.PHOTOS_URL }),
      },
    });
  if (!throttle) {
    builder
      .overrideProvider(ThrottlerGuard)
      .useValue({ canActivate: () => true });
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>({
    rawBody: true,
  });
  setupCors(app);
  setupLive(app);
  beforeInit?.(app);
  await app.init();
  return app;
}

/** The real app, with other values for some settings. */
export async function appWithSettings(
  settings: Record<string, unknown>,
): Promise<INestApplication<App>> {
  const get = Reflect.get(ConfigService.prototype, 'get') as (
    ...args: unknown[]
  ) => unknown;
  const spy = vi
    .spyOn(ConfigService.prototype, 'get')
    .mockImplementation(function (this: ConfigService, ...args: unknown[]) {
      return settings[args[0] as string] ?? get.apply(this, args);
    });
  try {
    return await createTestApp();
  } finally {
    spy.mockRestore();
  }
}

/**
 * Keeps one port open, for tests that send requests at the same moment.
 * The address matters: without it, macOS may pick a port another program uses
 * on 127.0.0.1, and that program would answer our requests.
 */
export async function listenLocally(app: INestApplication): Promise<void> {
  await app.listen(0, '127.0.0.1');
}

/** An access token, without going through the login route. */
export async function tokenFor(
  app: INestApplication,
  userId: number,
): Promise<string> {
  const { accessToken } = await app.get(TokenService).issue(String(userId));
  return accessToken;
}
