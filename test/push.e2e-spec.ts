import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { OutboxRelay } from '@nestjs/outbox';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { devices, orders } from '../src/db/schema.js';
import { DevicesService } from '../src/devices/devices.service.js';
import { LiveGateway } from '../src/live/live.gateway.js';
import { LateOrdersService } from '../src/orders/late-orders.service.js';
import { OrdersService } from '../src/orders/orders.service.js';
import { PushError } from '../src/push/push.sender.js';
import { PUSH_QUEUE } from '../src/push/push-job.js';
import { appWithSettings, tokenFor } from './support/app.js';
import {
  addOrder,
  addOwner,
  addRestaurant,
  addUser,
  openTestDb,
  resetDb,
} from './support/db.js';
import { pushesOf } from './support/push.js';
import type { InMemoryPushSender } from './support/push.js';

describe('Push', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let pushes: InMemoryPushSender;
  let queue: Queue;
  let ownerId: number;
  let customerId: number;
  let driverId: number;
  let restaurantId: number;

  beforeAll(async () => {
    app = await appWithSettings({ JOBS: 'on' });
    pushes = pushesOf(app);
    queue = app.get<Queue>(getQueueToken(PUSH_QUEUE));
  });
  beforeEach(async () => {
    await resetDb(db);
    pushes.clear();
    ownerId = await addOwner(db);
    restaurantId = await addRestaurant(db, { ownerId, name: 'Spice Route' });
    customerId = await addUser(db, { email: 'asha@example.com' });
    driverId = await addUser(db, {
      email: 'driver@example.com',
      role: 'driver',
    });
    await register(ownerId, 'owner-phone');
    await register(driverId, 'driver-phone');
    await register(customerId, 'phone');
    await register(customerId, 'tablet');
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const register = (userId: number, token: string) =>
    app.get(DevicesService).register(userId, token);
  const orderWith = (status: (typeof orders.$inferInsert)['status']) =>
    addOrder(db, {
      customerId,
      restaurantId,
      status,
      driverId: status === 'picked_up' ? driverId : undefined,
    });
  const post = async (path: string, userId: number) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${await tokenFor(app, userId)}`)
      .expect(200);
  const byOwner = (action: string, id: number) =>
    post(`/restaurants/${restaurantId}/orders/${id}/${action}`, ownerId);
  const runRelay = (from: INestApplication = app) =>
    from.get(OutboxRelay).runOnce();
  /** Waits until no push is waiting or being sent. */
  const allSent = () =>
    vi.waitFor(async () => {
      const { waiting, active, delayed } = await queue.getJobCounts();
      expect({ waiting, active, delayed }).toEqual({
        waiting: 0,
        active: 0,
        delayed: 0,
      });
    });
  const deliver = async () => {
    await runRelay();
    await allSent();
  };
  const receivers = () => pushes.sent.map(({ token }) => token).sort();
  /** One job failed and waits. Runs it now instead of in 10 seconds. */
  const tryAgain = async (meanwhile?: () => Promise<unknown>) => {
    await vi.waitFor(async () => expect(await queue.getDelayedCount()).toBe(1));
    await meanwhile?.();
    const [job] = await queue.getDelayed();
    await job.promote();
    await allSent();
  };

  it('pushes to every device of the customer when the restaurant accepts', async () => {
    const id = await orderWith('paid');

    await byOwner('accept', id);
    expect(pushes.sent).toEqual([]);
    await deliver();

    expect(receivers()).toEqual(['phone', 'tablet']);
    const [{ message }] = pushes.sent;
    expect(message.title).toBe(`Order #${id} is accepted`);
    expect(message.body).toContain('Spice Route');
    expect(message.data).toEqual({ orderId: String(id), status: 'accepted' });
  });

  it('tells the owner about a new paid order', async () => {
    const id = await orderWith('pending_payment');

    await db.transaction((tx) =>
      app.get(OrdersService).markPaid(tx, id, 24900),
    );
    await deliver();

    expect(receivers()).toEqual(['owner-phone']);
    expect(pushes.sent[0].message.title).toBe(`New order #${id}`);
  });

  it('tells the customer when the restaurant rejects', async () => {
    await byOwner('reject', await orderWith('paid'));
    await deliver();

    expect(receivers()).toEqual(['phone', 'tablet']);
  });

  it('tells the customer when the driver has the food, and when it is there', async () => {
    const id = await addOrder(db, {
      customerId,
      restaurantId,
      status: 'ready',
      driverId,
    });

    await post(`/deliveries/${id}/pick-up`, driverId);
    await deliver();
    await post(`/deliveries/${id}/deliver`, driverId);
    await deliver();

    expect(
      pushes.sent
        .filter(({ token }) => token === 'phone')
        .map(({ message }) => message.data.status),
    ).toEqual(['picked_up', 'delivered']);
    expect(pushes.sent).toHaveLength(4);
  });

  it.each([
    ['pending_payment', 'cancelUnpaid'],
    ['paid', 'cancelUnanswered'],
  ] as const)(
    'tells the customer when a %s order ends by itself',
    async (status, job) => {
      await orderWith(status);
      await db
        .update(orders)
        .set({ statusChangedAt: sql`now() - interval '1 hour'` });

      await app.get(LateOrdersService)[job]();
      await deliver();

      expect(receivers()).toEqual(['phone', 'tablet']);
      expect(pushes.sent[0].message.title).toContain('was cancelled');
    },
  );

  it('pushes nothing when the customer cancels', async () => {
    await post(`/orders/${await orderWith('paid')}/cancel`, customerId);
    await deliver();

    expect(pushes.sent).toEqual([]);
  });

  it('pushes nothing when the food is ready', async () => {
    await byOwner('ready', await orderWith('accepted'));
    await deliver();

    expect(pushes.sent).toEqual([]);
  });

  it('never names the address or the amount', async () => {
    await byOwner('accept', await orderWith('paid'));
    await deliver();

    const text = JSON.stringify(pushes.sent);
    expect(text).not.toContain('Test Street');
    expect(text).not.toMatch(/249|₹/);
  });

  it('tries one failing device again, without a second push to the others', async () => {
    pushes.answerNext('phone', new Error('The push service is down'));
    await byOwner('accept', await orderWith('paid'));
    await runRelay();

    await tryAgain(async () =>
      vi.waitFor(() => expect(receivers()).toEqual(['tablet'])),
    );

    expect(receivers()).toEqual(['phone', 'tablet']);
  });

  it('gives up at once when our own key is refused', async () => {
    pushes.answerNext('phone', new PushError('key refused', true));
    await byOwner('accept', await orderWith('paid'));
    await deliver();

    expect(receivers()).toEqual(['tablet']);
    const [job] = await queue.getFailed();
    expect(job.attemptsMade).toBe(1);
    expect(job.failedReason).toContain('key refused');
    // The device is fine: it stays.
    expect(await db.$count(devices)).toBe(4);
  });

  it('makes one job per device when the outbox sends the same message twice', async () => {
    await byOwner('accept', await orderWith('paid'));
    const { rows } = await db.execute<{ id: string }>(
      sql`select * from nest_outbox.messages where topic = 'order.changed'`,
    );
    await deliver();

    // As if the app stopped after adding the jobs, before noting that.
    await db.execute(sql`delete from nest_outbox.inbox`);
    await db.execute(sql`
      insert into nest_outbox.messages
      select * from json_populate_record(null::nest_outbox.messages, ${JSON.stringify(rows[0])}::json)`);
    expect(await runRelay()).toMatchObject({ published: 1 });
    await allSent();

    expect(receivers()).toEqual(['phone', 'tablet']);
  });

  it('waits in the outbox while Redis is down, without a second live update', async () => {
    await byOwner('accept', await orderWith('paid'));
    const live = vi.spyOn(LiveGateway.prototype, 'send');
    // Nothing listens on port 1.
    const other = await appWithSettings({ REDIS_URL: 'redis://127.0.0.1:1' });
    try {
      expect(await runRelay(other)).toMatchObject({ retried: 1 });
    } finally {
      await other.close();
    }
    expect(pushes.sent).toEqual([]);

    await db.execute(sql`update nest_outbox.messages set available_at = 0`);
    await deliver();

    expect(receivers()).toEqual(['phone', 'tablet']);
    expect(live).toHaveBeenCalledTimes(1);
  });

  it('deletes a device that the push service no longer knows', async () => {
    pushes.answerNext('phone', 'unknown-device');
    await byOwner('accept', await orderWith('paid'));
    await deliver();

    const rows = await db.select({ token: devices.token }).from(devices);
    expect(rows.map(({ token }) => token).sort()).toEqual([
      'driver-phone',
      'owner-phone',
      'tablet',
    ]);
    expect(await queue.getFailedCount()).toBe(0);
  });

  describe('pushes nothing', () => {
    it('when the order has moved on', async () => {
      const id = await orderWith('paid');
      await byOwner('accept', id);
      await byOwner('ready', id);

      await deliver();

      expect(await queue.getCompletedCount()).toBe(2);
      expect(pushes.sent).toEqual([]);
    });

    it('when the push waited in the queue for more than 10 minutes', async () => {
      pushes.answerNext('phone', new Error('The push service is down'));
      await byOwner('accept', await orderWith('paid'));
      await runRelay();

      await tryAgain(() =>
        db
          .update(orders)
          .set({ statusChangedAt: sql`now() - interval '11 minutes'` }),
      );

      expect(receivers()).toEqual(['tablet']);
      expect(await queue.getFailedCount()).toBe(0);
    });

    it('when the event waited in the outbox for more than 10 minutes', async () => {
      await byOwner('accept', await orderWith('paid'));
      const old = new Date(Date.now() - 11 * 60_000).toISOString();
      await db.execute(sql`
        update nest_outbox.messages
        set payload = jsonb_set(payload::jsonb, '{changedAt}', to_jsonb(${old}::text))
        where topic = 'order.changed'`);

      await deliver();

      expect(await queue.getCompletedCount()).toBe(0);
      expect(pushes.sent).toEqual([]);
    });

    it('to a device that changed its user while the job waited', async () => {
      pushes.answerNext('phone', new Error('The push service is down'));
      await byOwner('accept', await orderWith('paid'));
      await runRelay();

      const ravi = await addUser(db, { email: 'ravi@example.com' });
      await tryAgain(() => register(ravi, 'phone'));

      expect(receivers()).toEqual(['tablet']);
    });

    it('to a device that was removed while the job waited', async () => {
      pushes.answerNext('phone', new Error('The push service is down'));
      await byOwner('accept', await orderWith('paid'));
      await runRelay();

      await tryAgain(() => db.delete(devices));

      expect(receivers()).toEqual(['tablet']);
      expect(await queue.getFailedCount()).toBe(0);
    });
  });

  it('keeps no token in Redis or the logs', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn');
    const error = vi.spyOn(Logger.prototype, 'error');
    pushes.answerNext('phone', new Error('The token phone is not welcome'));
    const id = await orderWith('paid');
    await byOwner('accept', id);
    await runRelay();
    await vi.waitFor(async () => expect(await queue.getDelayedCount()).toBe(1));

    const [job] = await queue.getDelayed();
    expect(job.data).toEqual({
      deviceId: expect.any(Number) as number,
      orderId: id,
      status: 'accepted',
    });
    expect(JSON.stringify([job, job.stacktrace])).not.toContain('phone');
    const logged = [...warn.mock.calls, ...error.mock.calls];
    expect(logged.flat().join()).toContain(`order ${id}`);
    expect(logged.flat().join()).not.toContain('phone');
  });
});
