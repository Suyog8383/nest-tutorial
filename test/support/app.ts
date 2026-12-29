import type { INestApplication } from '@nestjs/common';
import { PasswordHasher, TokenService } from '@nestjs/authentication';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';

/** The real app, connected to the test database. Close it after the tests. */
export async function createTestApp(): Promise<INestApplication<App>> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    // The real cost is about 0.25 s per password: right in production, slow here.
    .overrideProvider(PasswordHasher)
    .useValue(new PasswordHasher({ logN: 10 }))
    .compile();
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
