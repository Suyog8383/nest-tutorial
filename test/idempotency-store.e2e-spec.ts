import { IdempotencyStorage } from '@nestjs/idempotency';
import { idempotencyStoreContract } from '@nestjs/idempotency/testing';
import { DrizzleIdempotencyStore } from '../src/common/idempotency.store.js';
import { openTestDb, resetDb } from './support/db.js';

/** The package's own tests for a store, races between callers included. */
describe('DrizzleIdempotencyStore', () => {
  const db = openTestDb();
  const store = new DrizzleIdempotencyStore(db, new IdempotencyStorage());

  beforeAll(() => resetDb(db));
  afterAll(() => db.$client.end());
  // Only the date is fake, so the database driver keeps its timers.
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());

  const cases = idempotencyStoreContract(() => store, {
    advanceTime: (ms) => {
      vi.setSystemTime(Date.now() + ms);
    },
    concurrent: true,
  });
  it.each(cases)('$name', ({ run }) => run());
});
