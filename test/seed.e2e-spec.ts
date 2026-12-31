import { sql } from 'drizzle-orm';
import {
  devices,
  idempotencyKeys,
  orders,
  payments,
  refreshTokens,
  users,
} from '../src/db/schema.js';
import { addUser, openTestDb, resetDb } from './support/db.js';
import { openTestRedis } from './support/redis.js';
import { TEST_DATABASE_URL } from './support/test-database-url.js';

describe('Seed', () => {
  const db = openTestDb();
  beforeEach(() => resetDb(db));
  afterAll(async () => {
    vi.unstubAllEnvs();
    await db.$client.end();
  });

  /** The script runs when it is imported, on the database set here. */
  const runSeed = async () => {
    vi.resetModules();
    vi.stubEnv('DATABASE_URL', TEST_DATABASE_URL);
    vi.stubEnv('ALLOW_DB_RESET', 'true');
    await import('../src/db/seed.js');
  };

  it('empties the cache and the queues that name ids', async () => {
    const redis = await openTestRedis();
    try {
      for (const key of [
        'menu:1',
        'menu:2',
        'bull:emails:1',
        'bull:push:1',
        'bull:schedule:meta',
      ]) {
        await redis.set(key, 'x');
      }

      await runSeed();

      // The schedule names no ids, so it stays.
      expect(await redis.keys('*')).toEqual(['bull:schedule:meta']);
    } finally {
      await redis.close();
    }
  });

  it('forgets everything old, and adds paid example orders', async () => {
    const userId = String(await addUser(db));
    await db
      .insert(devices)
      .values({ userId: Number(userId), token: 'old-phone' });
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

    await db.insert(idempotencyKeys).values({
      keyHash: 'old-key-hash',
      key: `${userId}:old-key`,
      fingerprint: 'old-request',
      expiresAt: later.getTime(),
    });
    await db.execute(sql`
      insert into nest_outbox.messages (id, topic, payload, headers, created_at, available_at)
      values ('old-refund', 'payment.refund', '{"paymentId": 1}', '{}', 0, 0)`);
    await db.execute(sql`
      insert into nest_outbox.inbox (consumer, message_id, processed_at)
      values ('payments', 'old-event', 0)`);

    await runSeed();

    expect(await db.$count(users)).toBe(5);
    // Kept, this login would now belong to the new user 1: the admin.
    expect(await db.$count(refreshTokens)).toBe(0);
    expect(await db.$count(devices)).toBe(0);

    // Kept, this key would give the new user 1 an order that is gone, and this
    // refund would take the money of the new payment 1.
    expect(await db.$count(idempotencyKeys)).toBe(0);
    expect(await db.$count(sql`nest_outbox.messages`)).toBe(0);
    expect(await db.$count(sql`nest_outbox.inbox`)).toBe(0);

    const added = await db.select({ status: orders.status }).from(orders);
    expect(added.map((order) => order.status)).toEqual([
      'paid',
      'accepted',
      'ready',
    ]);
    const paid = await db
      .select({
        orderId: payments.orderId,
        amountPaise: payments.amountPaise,
        status: payments.status,
      })
      .from(payments)
      .orderBy(payments.orderId);
    expect(paid).toEqual(
      [1, 2, 3].map((orderId) => ({
        orderId,
        amountPaise: 9000,
        status: 'succeeded',
      })),
    );
  });
});
