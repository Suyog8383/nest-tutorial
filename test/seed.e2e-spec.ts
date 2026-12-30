import { orders, refreshTokens, users } from '../src/db/schema.js';
import { addUser, openTestDb, resetDb } from './support/db.js';
import { TEST_DATABASE_URL } from './support/test-database-url.js';

describe('Seed', () => {
  const db = openTestDb();
  beforeEach(() => resetDb(db));
  afterAll(async () => {
    vi.unstubAllEnvs();
    await db.$client.end();
  });

  it('ends old logins and adds example orders', async () => {
    const userId = String(await addUser(db));
    const now = new Date();
    const later = new Date(now.getTime() + 60_000);
    await db.insert(refreshTokens).values({
      id: 'old-token-hash',
      familyId: 'old-login',
      userId,
      createdAt: now,
      expiresAt: later,
      familyExpiresAt: later,
    });

    // The script runs when it is imported, on the database set here.
    vi.stubEnv('DATABASE_URL', TEST_DATABASE_URL);
    vi.stubEnv('ALLOW_DB_RESET', 'true');
    await import('../src/db/seed.js');

    expect(await db.$count(users)).toBe(5);
    // Kept, this login would now belong to the new user 1: the admin.
    expect(await db.$count(refreshTokens)).toBe(0);

    const added = await db.select({ status: orders.status }).from(orders);
    expect(added.map((order) => order.status)).toEqual([
      'paid',
      'accepted',
      'ready',
    ]);
  });
});
