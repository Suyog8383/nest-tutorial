import type { INestApplication } from '@nestjs/common';
import { OutboxRelay } from '@nestjs/outbox';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { FakeProvider } from '../fake-provider/server.js';
import { orders, payments } from '../src/db/schema.js';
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
      sql`select topic, payload from nest_outbox.messages`,
    );
    return rows;
  };
  /** Sends what is due, like the relay does every second in the real app. */
  const runRelay = (from: INestApplication = app) =>
    from.get(OutboxRelay).runOnce();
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
});
