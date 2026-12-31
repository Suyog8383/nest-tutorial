import { randomUUID } from 'node:crypto';
import { connect, createServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import { MailConnectionError, MailSmtpError } from '@nestjs/mail';
import type { InMemoryMailTransport } from '@nestjs/mail';
import { OutboxRelay } from '@nestjs/outbox';
import type { Queue } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { orders } from '../src/db/schema.js';
import { EMAILS_QUEUE } from '../src/notifications/email-job.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import { RefundsService } from '../src/payments/refunds.service.js';
import { LateOrdersService } from '../src/orders/late-orders.service.js';
import { OrdersService } from '../src/orders/orders.service.js';
import { appWithSettings, tokenFor } from './support/app.js';
import {
  addOrder,
  addOwner,
  addPayment,
  addRestaurant,
  addUser,
  openTestDb,
  resetDb,
} from './support/db.js';
import { mailboxOf } from './support/mail.js';

describe('Emails', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let mailbox: InMemoryMailTransport;
  let queue: Queue;
  let ownerId: number;
  let customerId: number;
  let restaurantId: number;

  beforeAll(async () => {
    app = await appWithSettings({ JOBS: 'on' });
    mailbox = mailboxOf(app);
    queue = app.get<Queue>(getQueueToken(EMAILS_QUEUE));
  });
  beforeEach(async () => {
    await resetDb(db);
    mailbox.clear();
    ownerId = await addOwner(db);
    restaurantId = await addRestaurant(db, { ownerId, name: 'Spice Route' });
    customerId = await addUser(db, { email: 'asha@example.com' });
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const addOrderWith = (
    status: 'pending_payment' | 'paid',
    items = [
      { name: 'Paneer Tikka', pricePaise: 24950, quantity: 2 },
      { name: 'Naan', pricePaise: 4500, quantity: 1 },
    ],
  ) => addOrder(db, { customerId, restaurantId, status, items });
  /** What the provider's webhook does. */
  const markPaid = (id: number) =>
    db.transaction((tx) => app.get(OrdersService).markPaid(tx, id, 54400));
  const act = async (path: string, userId: number) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${await tokenFor(app, userId)}`)
      .expect(200);
  const makeOld = () =>
    db.update(orders).set({ statusChangedAt: sql`now() - interval '1 hour'` });
  const runRelay = (from: INestApplication = app) =>
    from.get(OutboxRelay).runOnce();
  const waitingMessages = () =>
    db.$count(sql`nest_outbox.messages where topic = 'email.send'`);
  /** Waits until no email is waiting or being sent. */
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

  it('sends the customer one email after the order is paid', async () => {
    const id = await addOrderWith('pending_payment');

    await markPaid(id);
    mailbox.assertNotSent();
    await deliver();

    expect(mailbox.mails).toHaveLength(1);
    const mail = mailbox.assertSent({ to: 'asha@example.com' });
    expect(mail.subject).toBe(`Order #${id} is paid`);
    expect(mail.text).toContain('Spice Route');
    expect(mail.text).toMatch(/2 × Paneer Tikka\s+₹499\.00/);
    expect(mail.text).toMatch(/1 × Naan\s+₹45\.00/);
    expect(mail.text).toMatch(/Total\s+₹544\.00/);
  });

  it('sends one when the restaurant rejects, and says the money comes back', async () => {
    const id = await addOrderWith('paid');
    await addPayment(db, { orderId: id, amountPaise: 54400 });

    await act(`/restaurants/${restaurantId}/orders/${id}/reject`, ownerId);
    // The refund is in the same outbox, and there is no provider here.
    await deliver();

    expect(mailbox.mails).toHaveLength(1);
    const mail = mailbox.assertSent({ to: 'asha@example.com' });
    expect(mail.subject).toBe(`Order #${id} was rejected`);
    expect(mail.text).toContain('₹544.00 is on its way back');
  });

  it('says why when nobody paid in time', async () => {
    const id = await addOrderWith('pending_payment');
    await makeOld();

    await app.get(LateOrdersService).cancelUnpaid();
    await deliver();

    expect(mailbox.mails).toHaveLength(1);
    const mail = mailbox.assertSent({ to: 'asha@example.com' });
    expect(mail.subject).toBe(`Order #${id} was cancelled`);
    expect(mail.text).toContain("didn't get your payment in 15 minutes");
  });

  it("says why when the restaurant didn't answer", async () => {
    const id = await addOrderWith('paid');
    await makeOld();

    await app.get(LateOrdersService).cancelUnanswered();
    await deliver();

    expect(mailbox.mails).toHaveLength(1);
    const mail = mailbox.assertSent({ to: 'asha@example.com' });
    expect(mail.subject).toBe(`Order #${id} was cancelled`);
    expect(mail.text).toContain("Spice Route didn't answer in 10 minutes");
    expect(mail.text).toContain('₹544.00 is on its way back');
  });

  it('sends nothing when the customer cancels', async () => {
    const id = await addOrderWith('pending_payment');

    await act(`/orders/${id}/cancel`, customerId);

    expect(await waitingMessages()).toBe(0);
  });

  it('sends nothing when the transaction fails', async () => {
    const id = await addOrderWith('pending_payment');

    await expect(
      db.transaction(async (tx) => {
        await app.get(OrdersService).markPaid(tx, id, 54400);
        throw new Error('The database is gone');
      }),
    ).rejects.toThrow('The database is gone');

    expect(await waitingMessages()).toBe(0);
  });

  it('makes one job when the outbox sends the same message twice', async () => {
    await markPaid(await addOrderWith('pending_payment'));
    const { rows } = await db.execute<{ id: string }>(
      sql`select * from nest_outbox.messages where topic = 'email.send'`,
    );
    await deliver();

    // As if the app stopped after adding the job, before noting that.
    const [message] = rows;
    await db.execute(sql`delete from nest_outbox.inbox`);
    await db.execute(sql`
      insert into nest_outbox.messages
      select * from json_populate_record(null::nest_outbox.messages, ${JSON.stringify(message)}::json)`);
    expect(await runRelay()).toMatchObject({ published: 1 });
    await allSent();

    expect(mailbox.mails).toHaveLength(1);
  });

  it('tries again when the mail server is down', async () => {
    mailbox.failNext(
      new MailConnectionError('The mail server is down', {
        permanent: false,
        cause: new Error('ECONNREFUSED'),
      }),
    );
    await markPaid(await addOrderWith('pending_payment'));
    await runRelay();
    await vi.waitFor(async () => expect(await queue.getDelayedCount()).toBe(1));
    mailbox.assertNotSent();

    // Skips the wait before the next try.
    const [job] = await queue.getDelayed();
    await job.promote();
    await allSent();

    expect(mailbox.mails).toHaveLength(1);
  });

  it('gives up at once when the address is refused', async () => {
    mailbox.failNext(
      new MailSmtpError('RCPT TO:<asha@example.com>', {
        code: 550,
        text: 'asha@example.com is unknown',
      }),
    );
    await markPaid(await addOrderWith('pending_payment'));
    await deliver();

    mailbox.assertNotSent();
    const [job] = await queue.getFailed();
    expect(job.attemptsMade).toBe(1);
    // Redis and the logs must not hold the customer's address.
    expect(JSON.stringify(job)).not.toContain('asha');
    expect(job.failedReason).toBe('MailSmtpError 550');
  });

  it('keeps the message in the outbox while Redis is down, and sends it later', async () => {
    const sockets: Socket[] = [];
    // Passes everything on to the real Redis, once it is "started".
    const proxy = createServer((socket) => {
      const real = connect(6380, '127.0.0.1');
      sockets.push(socket, real);
      socket.pipe(real).pipe(socket);
    });
    const listen = (port: number) =>
      new Promise<void>((resolve) => proxy.listen(port, '127.0.0.1', resolve));
    await listen(0);
    const { port } = proxy.address() as AddressInfo;
    await new Promise((resolve) => proxy.close(resolve));

    const other = await appWithSettings({
      REDIS_URL: `redis://127.0.0.1:${port}/1`,
    });
    try {
      await markPaid(await addOrderWith('pending_payment'));
      expect(await runRelay(other)).toMatchObject({ retried: 1 });
      expect(await waitingMessages()).toBe(1);

      await listen(port);
      await vi.waitFor(
        async () => {
          await db.execute(
            sql`update nest_outbox.messages set available_at = 0`,
          );
          await runRelay(other);
          expect(await waitingMessages()).toBe(0);
        },
        { timeout: 4000, interval: 100 },
      );
      // The first app has the worker.
      await allSent();
      expect(mailbox.mails).toHaveLength(1);
    } finally {
      await other.close();
      for (const socket of sockets) socket.destroy();
      proxy.close();
    }
  }, 10_000);

  it('sends an email that was given up while Redis was down for hours', async () => {
    await markPaid(await addOrderWith('pending_payment'));
    await db.execute(sql`update nest_outbox.messages set attempts = 29`);
    // Nothing listens on port 1.
    const other = await appWithSettings({ REDIS_URL: 'redis://127.0.0.1:1' });
    try {
      expect(await runRelay(other)).toMatchObject({ deadLettered: 1 });
    } finally {
      await other.close();
    }
    const notifications = app.get(NotificationsService);

    expect(await notifications.retryGivenUp()).toBe(1);
    expect(await notifications.retryGivenUp()).toBe(0);
    await deliver();

    expect(mailbox.mails).toHaveLength(1);
  });

  it.each(['rejected', 'cancelled'] as const)(
    "doesn't say an order is paid when it is already %s",
    async (status) => {
      const id = await addOrderWith('pending_payment');
      await markPaid(id);
      await db.update(orders).set({ status }).where(eq(orders.id, id));

      await deliver();

      mailbox.assertNotSent();
      expect(await queue.getFailedCount()).toBe(0);
    },
  );

  it('still confirms the payment when the restaurant was faster', async () => {
    const id = await addOrderWith('pending_payment');
    await markPaid(id);
    await act(`/restaurants/${restaurantId}/orders/${id}/accept`, ownerId);

    await deliver();

    const { text } = mailbox.assertSent();
    expect(text).toContain('We got your payment');
    // Not true any more.
    expect(text).not.toContain('in the next 10 minutes');
  });

  it('shows a dish name with HTML as text', async () => {
    const id = await addOrderWith('pending_payment', [
      { name: '<b>Free</b> & fresh', pricePaise: 54400, quantity: 1 },
    ]);

    await markPaid(id);
    await deliver();

    const { html } = mailbox.assertSent();
    expect(html).toContain('&lt;b&gt;Free&lt;/b&gt; &amp; fresh');
    expect(html).not.toContain('<b>Free');
  });

  describe('to the admins', () => {
    const admins = ['admin1@example.com', 'admin2@example.com'];

    beforeEach(async () => {
      for (const email of admins) await addUser(db, { email, role: 'admin' });
    });

    // And a second: the clocks of the app and the database differ a little.
    const readyFrom = async (minutesAgo: number, driverId?: number) => {
      const id = await addOrder(db, {
        customerId,
        restaurantId,
        status: 'ready',
        driverId,
      });
      await db
        .update(orders)
        .set({
          statusChangedAt: sql`now() - make_interval(mins => ${minutesAgo}, secs => 1)`,
        })
        .where(eq(orders.id, id));
      return id;
    };
    const report = () => app.get(LateOrdersService).reportUnclaimed();
    const giveUpRefund = () =>
      db.execute(sql`
        insert into nest_outbox.dead_letters
          (id, seq, topic, payload, headers, created_at, attempts, history, reason, failed_at)
        values (${randomUUID()}, 1, 'payment.refund', '{"paymentId":1}', '{}', 1, 30, '[]', 'exhausted', 1)`);

    it('emails every admin once about an order without a driver for 30 minutes', async () => {
      const id = await readyFrom(30);

      expect(await report()).toBe(1);
      expect(await report()).toBe(0);
      await deliver();

      expect(mailbox.mails).toHaveLength(1);
      const mail = mailbox.assertSent();
      expect(mail.to.map(({ address }) => address)).toEqual(admins);
      expect(mail.subject).toBe(`Order #${id} has no driver`);
      expect(mail.text).toContain('Spice Route');
    });

    it('asks once when two runs overlap', async () => {
      for (let i = 0; i < 5; i++) await readyFrom(30);

      const [a, b] = await Promise.all([report(), report()]);

      expect(a + b).toBe(5);
      expect(await waitingMessages()).toBe(5);
    });

    it('leaves the order ready, so a driver can still claim it', async () => {
      const id = await readyFrom(30);
      const driver = await addUser(db, {
        email: 'driver@example.com',
        role: 'driver',
      });

      await report();

      await act(`/deliveries/${id}/claim`, driver);
    });

    it('says nothing after 29 minutes, or when a driver has it', async () => {
      const driverId = await addUser(db, {
        email: 'driver@example.com',
        role: 'driver',
      });
      await readyFrom(29);
      await readyFrom(60, driverId);

      expect(await report()).toBe(0);
    });

    it('sends nothing when a driver came before the email was sent', async () => {
      const id = await readyFrom(30);
      await report();
      const driverId = await addUser(db, {
        email: 'driver@example.com',
        role: 'driver',
      });
      await db.update(orders).set({ driverId }).where(eq(orders.id, id));

      await deliver();

      mailbox.assertNotSent();
      expect(await queue.getFailedCount()).toBe(0);
    });

    it('tells how many refunds were given up, and nothing when there are none', async () => {
      const refunds = app.get(RefundsService);
      await refunds.reportFailed();
      expect(await waitingMessages()).toBe(0);

      await giveUpRefund();
      await giveUpRefund();
      await refunds.reportFailed();
      await deliver();

      expect(mailbox.mails).toHaveLength(1);
      const mail = mailbox.assertSent();
      expect(mail.to.map(({ address }) => address)).toEqual(admins);
      expect(mail.subject).toBe('Refunds need your help: 2');
      expect(mail.text).toContain('GET /admin/failed-refunds');
    });
  });

  it('keeps only ids in the job', async () => {
    const id = await addOrderWith('pending_payment');
    await markPaid(id);
    await deliver();

    const [job] = await queue.getCompleted();
    expect(job.data).toEqual({ kind: 'order-paid', orderId: id });
  });
});
