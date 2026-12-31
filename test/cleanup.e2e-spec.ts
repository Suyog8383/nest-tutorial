import type { INestApplication } from '@nestjs/common';
import { signWebhook } from '@nestjs/webhooks/testing';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  devices,
  idempotencyKeys,
  orders,
  payments,
} from '../src/db/schema.js';
import { CleanupService } from '../src/jobs/cleanup.service.js';
import { createTestApp } from './support/app.js';
import {
  addOrder,
  addOwner,
  addRestaurant,
  addUser,
  openTestDb,
  resetDb,
} from './support/db.js';
import { TEST_PROVIDER } from './support/test-provider.js';

const DAY = 24 * 60 * 60_000;
const { webhookSecret: secret } = TEST_PROVIDER;

describe('Cleanup', () => {
  const db = openTestDb();
  let app: INestApplication<App>;

  beforeAll(async () => {
    app = await createTestApp();
  });
  beforeEach(() => resetDb(db));
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const cleanUp = () => app.get(CleanupService).run();
  const addKeys = (names: string[], expiresAt: number) =>
    db.insert(idempotencyKeys).values(
      names.map((name) => ({
        keyHash: name,
        key: name,
        fingerprint: 'f',
        expiresAt,
      })),
    );
  const seenMessages = async () => {
    const { rows } = await db.execute<{ message_id: string }>(
      sql`select message_id from nest_outbox.inbox order by message_id`,
    );
    return rows.map((row) => row.message_id);
  };

  it('deletes expired idempotency keys and old message ids, and keeps the others', async () => {
    const now = Date.now();
    await addKeys(['expired'], now - 1000);
    await addKeys(['valid'], now + 60_000);
    await db.execute(sql`
      insert into nest_outbox.inbox (consumer, message_id, processed_at)
      values ('c', 'old', ${now - 31 * DAY}), ('c', 'recent', ${now - 29 * DAY})`);

    await cleanUp();

    const keys = await db.select().from(idempotencyKeys);
    expect(keys.map(({ key }) => key)).toEqual(['valid']);
    expect(await seenMessages()).toEqual(['recent']);
  });

  it('deletes devices that were not seen for 60 days', async () => {
    const userId = await addUser(db);
    const seen = (days: number) => sql`now() - make_interval(days => ${days})`;
    await db.insert(devices).values([
      { userId, token: 'old', lastSeenAt: seen(61) },
      { userId, token: 'recent', lastSeenAt: seen(59) },
    ]);

    await cleanUp();

    const rows = await db.select().from(devices);
    expect(rows.map(({ token }) => token)).toEqual(['recent']);
  });

  it('deletes more than one batch', async () => {
    const names = Array.from({ length: 2500 }, (_, i) => `key ${i}`);
    await addKeys(names, Date.now() - 1000);

    await cleanUp();

    expect(await db.$count(idempotencyKeys)).toBe(0);
  });

  it('still refuses a repeated webhook after the cleanup', async () => {
    const orderId = await addOrder(db, {
      customerId: await addUser(db),
      restaurantId: await addRestaurant(db, { ownerId: await addOwner(db) }),
    });
    const { body, headers } = signWebhook({
      scheme: 'standard',
      secret,
      payload: {
        type: 'payment.succeeded',
        timestamp: new Date().toISOString(),
        data: {
          id: 'pay_1',
          amount: 24900,
          currency: 'INR',
          reference: String(orderId),
          status: 'succeeded',
        },
      },
    });
    const send = () =>
      request(app.getHttpServer())
        .post('/webhooks/payments')
        .set(headers)
        .send(body)
        .expect(200);
    await send();
    const seen = await seenMessages();
    expect(seen).toHaveLength(1);

    await cleanUp();
    await send();

    expect(await seenMessages()).toEqual(seen);
    expect(await db.$count(payments)).toBe(1);
    const [order] = await db.select().from(orders);
    expect(order.status).toBe('paid');
  });
});
