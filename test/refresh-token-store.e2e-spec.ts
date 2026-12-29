import { AuthenticationStorage } from '@nestjs/authentication';
import { authenticationStoreContract } from '@nestjs/authentication/testing';
import { RefreshTokenDrizzleStore } from '../src/auth/refresh-token.store.js';
import { openTestDb, resetDb } from './support/db.js';

/** The package's own rules for a token store, real races included. */
describe('RefreshTokenDrizzleStore', () => {
  const db = openTestDb();
  afterAll(() => db.$client.end());

  const cases = authenticationStoreContract(
    async () => {
      await resetDb(db);
      return {
        refreshTokens: new RefreshTokenDrizzleStore(
          db,
          new AuthenticationStorage(),
        ),
      };
    },
    { contracts: ['refreshTokens'], concurrent: true },
  );

  for (const c of cases) it(c.name, () => c.run());
});
