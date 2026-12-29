import type { INestApplication } from '@nestjs/common';
import { PasswordHasher, TokenService } from '@nestjs/authentication';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';

/**
 * The real app, connected to the test database. Close it after the tests.
 * Rate limits are off unless `throttle` is true, so other tests don't hit them.
 */
export async function createTestApp({
  throttle = false,
}: { throttle?: boolean } = {}): Promise<INestApplication<App>> {
  const builder = Test.createTestingModule({
    imports: [AppModule],
  })
    // The real cost is about 0.25 s per password: right in production, slow here.
    .overrideProvider(PasswordHasher)
    .useValue(new PasswordHasher({ logN: 10 }));
  if (!throttle) {
    builder
      .overrideProvider(ThrottlerGuard)
      .useValue({ canActivate: () => true });
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  await app.init();
  return app;
}

/** An access token, without going through the login route. */
export async function tokenFor(
  app: INestApplication,
  userId: number,
): Promise<string> {
  const { accessToken } = await app.get(TokenService).issue(String(userId));
  return accessToken;
}
