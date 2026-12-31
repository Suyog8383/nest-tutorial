import type { INestApplication } from '@nestjs/common';
import { OutboxRelay } from '@nestjs/outbox';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { FakeProvider } from '../fake-provider/server.js';
import { orders, payments } from '../src/db/schema.js';
import { PaymentsRepository } from '../src/payments/payments.repository.js';
import type { FailedRefund } from '../src/payments/payments.schemas.js';
import { StockService } from '../src/restaurants/stock.service.js';
import { createTestApp, listenLocally, tokenFor } from './support/app.js';
import {
  addOrder,
  addOwner,
  addRestaurant,
  addUser,
  openTestDb,
  resetDb,
} from './support/db.js';
import { startTestProvider } from './support/provider.js';

describe('Refunds', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let provider: FakeProvider;
  let customerId: number;
  let restaurantId: number;
  let customer: string;
  let owner: string;

  beforeAll(async () => {
    app = await createTestApp();
    await listenLocally(app);
  });
  beforeEach(async () => {
    await resetDb(db);
    provider = await startTestProvider(app);
    const ownerId = await addOwner(db);
    restaurantId = await addRestaurant(db, { ownerId });
    customerId = await addUser(db);
    customer = await tokenFor(app, customerId);
    owner = await tokenFor(app, ownerId);
  });
  afterEach(() => provider.close());
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const post = (path: string, token = customer) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${token}`);
  const cancel = (id: number) => post(`/orders/${id}/cancel`);
  const newOrder = () => addOrder(db, { customerId, restaurantId });
  const openPage = async (id: number) => {
    const { body } = await post(`/orders/${id}/payment`).expect(200);
    return body as { paymentId: string; checkoutUrl: string };
  };
  const pressPay = (checkoutUrl: string) =>
    fetch(`${checkoutUrl}/pay`, { method: 'POST' });
  const orderStatus = async (id: number) => {
    const [row] = await db.select().from(orders).where(eq(orders.id, id));
    return row.status;
  };
  const paymentsOf = (orderId: number) =>
    db.select().from(payments).where(eq(payments.orderId, orderId));
  const paymentStatus = async (orderId: number) =>
    (await paymentsOf(orderId)).map(({ status }) => status);
  /** An order the customer really paid for at the provider. */
  const paidOrder = async () => {
    const id = await newOrder();
    const { paymentId, checkoutUrl } = await openPage(id);
    await pressPay(checkoutUrl);
    await vi.waitFor(async () => expect(await orderStatus(id)).toBe('paid'));
    return { id, paymentId };
  };
  const waiting = async () => {
    const { rows } = await db.execute<{ topic: string }>(
      sql`select topic, payload from nest_outbox.messages where topic = 'payment.refund'`,
    );
    return rows;
  };
  /** Sends what is due, like the relay does every second in the real app. */
  const runRelay = async (from: INestApplication = app) => {
    // These tests are about refunds, which share the outbox with others.
    await db.execute(
      sql`delete from nest_outbox.messages where topic <> 'payment.refund'`,
    );
    return from.get(OutboxRelay).runOnce();
  };
  /** Skips the wait before the next try. */
  const skipWait = () =>
    db.execute(sql`update nest_outbox.messages set available_at = 0`);

  it('refunds a paid order when the customer cancels it', async () => {
    const { id, paymentId } = await paidOrder();

    await cancel(id).expect(200);
    expect(await paymentStatus(id)).toEqual(['refund_pending']);
    // The customer doesn't wait for the provider.
    expect(provider.refunds.size).toBe(0);

    await runRelay();

    expect(provider.refunds).toEqual(new Map([[paymentId, 24900]]));
    const [payment] = await paymentsOf(id);
    expect(payment.status).toBe('refunded');
    expect(payment.refundedAt).toBeInstanceOf(Date);
    expect(await waiting()).toEqual([]);
  });

  it('refunds a paid order when the restaurant rejects it', async () => {
    const { id, paymentId } = await paidOrder();

    await post(
      `/restaurants/${restaurantId}/orders/${id}/reject`,
      owner,
    ).expect(200);
    await runRelay();

    expect(provider.refunds.get(paymentId)).toBe(24900);
    expect(await paymentStatus(id)).toEqual(['refunded']);
  });

  it('sends no refund when an unpaid order is cancelled', async () => {
    const id = await newOrder();

    await cancel(id).expect(200);

    expect(await waiting()).toEqual([]);
  });

  it('keeps the money when the restaurant accepts the order', async () => {
    const { id } = await paidOrder();

    await post(
      `/restaurants/${restaurantId}/orders/${id}/accept`,
      owner,
    ).expect(200);

    expect(await paymentStatus(id)).toEqual(['succeeded']);
    expect(await waiting()).toEqual([]);
  });

  it('refunds a payment that came after the order was cancelled', async () => {
    const id = await newOrder();
    const { paymentId, checkoutUrl } = await openPage(id);
    await cancel(id).expect(200);

    await pressPay(checkoutUrl);
    await vi.waitFor(async () => expect(await waiting()).toHaveLength(1));
    await runRelay();

    expect(provider.refunds.get(paymentId)).toBe(24900);
    expect(await paymentStatus(id)).toEqual(['refunded']);
    expect(await orderStatus(id)).toBe('cancelled');
  });

  it('sends nothing when the cancelling transaction fails', async () => {
    const { id } = await paidOrder();
    vi.spyOn(app.get(StockService), 'giveBack').mockRejectedValueOnce(
      new Error('The database is gone'),
    );

    await cancel(id).expect(500);

    expect(await orderStatus(id)).toBe('paid');
    expect(await paymentStatus(id)).toEqual(['succeeded']);
    expect(await waiting()).toEqual([]);
  });

  it('tries again when the provider is down, and refunds once', async () => {
    const { id, paymentId } = await paidOrder();
    await cancel(id).expect(200);
    provider.failNext(2);

    expect(await runRelay()).toMatchObject({ retried: 1 });
    // Too early for the second try.
    expect(await runRelay()).toMatchObject({ claimed: 0 });
    expect(await paymentStatus(id)).toEqual(['refund_pending']);

    await skipWait();
    expect(await runRelay()).toMatchObject({ retried: 1 });
    await skipWait();
    expect(await runRelay()).toMatchObject({ published: 1 });

    expect(provider.refunds).toEqual(new Map([[paymentId, 24900]]));
    expect(await paymentStatus(id)).toEqual(['refunded']);
  });

  it("refunds once when the provider's answer gets lost", async () => {
    const { id, paymentId } = await paidOrder();
    await cancel(id).expect(200);
    provider.loseNextAnswer();

    expect(await runRelay()).toMatchObject({ retried: 1 });
    // The money went back, but we don't know it yet.
    expect(provider.refunds.size).toBe(1);
    expect(await paymentStatus(id)).toEqual(['refund_pending']);

    await skipWait();
    expect(await runRelay()).toMatchObject({ published: 1 });

    expect(provider.refunds).toEqual(new Map([[paymentId, 24900]]));
    expect(await paymentStatus(id)).toEqual(['refunded']);
  });

  it('sends the refund after a restart', async () => {
    const { id, paymentId } = await paidOrder();
    await cancel(id).expect(200);

    // A new app knows nothing except what is in the database.
    const restarted = await createTestApp();
    try {
      await runRelay(restarted);
    } finally {
      await restarted.close();
    }

    expect(provider.refunds.get(paymentId)).toBe(24900);
    expect(await paymentStatus(id)).toEqual(['refunded']);
  });

  it('never keeps the money when paying and cancelling at the same moment', async () => {
    for (let round = 0; round < 20; round++) {
      const id = await newOrder();
      const { paymentId, checkoutUrl } = await openPage(id);

      await Promise.all([pressPay(checkoutUrl), cancel(id).expect(200)]);
      await vi.waitFor(async () => expect(await waiting()).toHaveLength(1));
      await runRelay();

      expect(await orderStatus(id)).toBe('cancelled');
      expect(await paymentStatus(id)).toEqual(['refunded']);
      expect(provider.refunds.get(paymentId)).toBe(24900);
    }
  });

  describe('that failed', () => {
    let admin: string;

    beforeEach(async () => {
      const id = await addUser(db, {
        email: 'admin@example.com',
        role: 'admin',
      });
      admin = await tokenFor(app, id);
    });

    const failedRefunds = async () => {
      const { body } = await request(app.getHttpServer())
        .get('/admin/failed-refunds')
        .set('Authorization', `Bearer ${admin}`)
        .expect(200);
      return (body as { items: FailedRefund[] }).items;
    };
    const retry = (id: string, token = admin) =>
      post(`/admin/failed-refunds/${id}/retry`, token);
    /** Tries the refund until the relay gives up. */
    const useAllTries = async () => {
      for (let i = 1; i < 30; i++) {
        expect(await runRelay()).toMatchObject({ retried: 1 });
        await skipWait();
      }
      expect(await runRelay()).toMatchObject({ deadLettered: 1 });
    };
    /** A cancelled order whose refund the provider refused. */
    const refusedRefund = async () => {
      const order = await paidOrder();
      await cancel(order.id).expect(200);
      provider.failNext(1, 422);
      await runRelay();
      const [refund] = await failedRefunds();
      return { ...order, refundId: refund.id };
    };

    it('gives up after 30 failures, and shows the refund to an admin', async () => {
      const { id } = await paidOrder();
      await cancel(id).expect(200);
      expect(await failedRefunds()).toEqual([]);
      provider.failNext(30);

      await useAllTries();

      const [payment] = await paymentsOf(id);
      expect(payment.status).toBe('refund_pending');
      expect(await failedRefunds()).toEqual([
        {
          id: expect.any(String) as string,
          paymentId: payment.id,
          orderId: id,
          amountPaise: 24900,
          error: 'The provider answered 500',
          failedAt: expect.stringMatching(/^\d{4}-.*Z$/) as string,
        },
      ]);
    });

    it('keeps trying for hours, with at most 15 minutes between tries', async () => {
      const { id } = await paidOrder();
      await cancel(id).expect(200);
      provider.failNext(29);
      const waits: number[] = [];

      for (let i = 0; i < 29; i++) {
        await runRelay();
        const { rows } = await db.execute<{ wait: string }>(
          sql`select available_at - ${Date.now()}::bigint as wait from nest_outbox.messages`,
        );
        waits.push(Number(rows[0].wait));
        await skipWait();
      }

      const total = waits.reduce((sum, wait) => sum + wait, 0);
      expect(waits[0]).toBeLessThanOrEqual(1000);
      expect(Math.max(...waits)).toBeLessThanOrEqual(15 * 60_000);
      expect(total).toBeGreaterThan(2 * 60 * 60_000);
    });

    it.each([401, 403])(
      'tries again after a %d: our key is wrong, not the refund',
      async (status) => {
        const { id } = await paidOrder();
        await cancel(id).expect(200);
        provider.failNext(1, status);

        expect(await runRelay()).toMatchObject({ retried: 1 });
      },
    );

    it('gives up at once when the provider refuses the refund', async () => {
      const { id } = await paidOrder();
      await cancel(id).expect(200);
      provider.failNext(1, 422);

      expect(await runRelay()).toMatchObject({ deadLettered: 1 });

      expect(await failedRefunds()).toMatchObject([
        { orderId: id, error: 'The provider answered 422' },
      ]);
    });

    it("says when the provider can't be reached", async () => {
      const { id } = await paidOrder();
      await cancel(id).expect(200);
      await provider.close();

      await useAllTries();

      expect(await failedRefunds()).toMatchObject([
        { error: "The provider couldn't be reached" },
      ]);
    });

    it("doesn't show the details of an error on our side", async () => {
      const { id } = await paidOrder();
      await cancel(id).expect(200);
      const markRefunded = vi
        .spyOn(app.get(PaymentsRepository), 'markRefunded')
        .mockRejectedValue(new Error('Failed query: update payments'));

      await useAllTries();
      markRefunded.mockRestore();

      expect(await failedRefunds()).toMatchObject([
        { error: 'Something went wrong on our side' },
      ]);
    });

    it('refunds after an admin retries it', async () => {
      const { id, paymentId, refundId } = await refusedRefund();

      await retry(refundId).expect(202, { retrying: true });
      expect(await failedRefunds()).toEqual([]);
      await runRelay();

      expect(provider.refunds).toEqual(new Map([[paymentId, 24900]]));
      expect(await paymentStatus(id)).toEqual(['refunded']);
    });

    it('shows a refund again when the retry fails too', async () => {
      const { refundId } = await refusedRefund();

      await retry(refundId).expect(202);
      provider.failNext(1, 422);
      await runRelay();

      expect(await failedRefunds()).toMatchObject([{ id: refundId }]);
    });

    it('accepts one of two retries at the same moment', async () => {
      const { refundId } = await refusedRefund();

      const answers = await Promise.all([retry(refundId), retry(refundId)]);

      const statuses = answers.map(({ status }) => status);
      expect(statuses.toSorted((a, b) => a - b)).toEqual([202, 404]);
      expect(await waiting()).toHaveLength(1);
    });

    it('answers 404 when retrying an unknown refund, or one that was retried already', async () => {
      const { refundId } = await refusedRefund();
      await retry('019b0000-0000-7000-8000-000000000000').expect(404);

      await retry(refundId).expect(202);
      await retry(refundId).expect(404);
    });

    it('answers 400 when the id is not valid', async () => {
      await retry('1').expect(400);
    });

    it("leaves other messages' failures alone", async () => {
      const { refundId } = await refusedRefund();
      await db.execute(
        sql`update nest_outbox.dead_letters set topic = 'something.else'`,
      );

      expect(await failedRefunds()).toEqual([]);
      await retry(refundId).expect(404);
    });

    it.each(['customer', 'restaurant_owner', 'driver'] as const)(
      'answers 403 for role %s',
      async (role) => {
        const { refundId } = await refusedRefund();
        const id = await addUser(db, { email: 'other@example.com', role });
        const token = await tokenFor(app, id);

        await request(app.getHttpServer())
          .get('/admin/failed-refunds')
          .set('Authorization', `Bearer ${token}`)
          .expect(403);
        await retry(refundId, token).expect(403);
        expect(await failedRefunds()).toHaveLength(1);
      },
    );
  });

  it('marks a payment refunded when the money already went back', async () => {
    const { id, paymentId } = await paidOrder();
    await cancel(id).expect(200);
    // For example by hand, on the provider's website.
    provider.refunds.set(paymentId, 24900);

    expect(await runRelay()).toMatchObject({ published: 1 });

    expect(await paymentStatus(id)).toEqual(['refunded']);
  });
});
