import type { INestApplication } from '@nestjs/common';
import { signWebhook } from '@nestjs/webhooks/testing';
import { asc, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { dishes, orderItems, orders, payments } from '../src/db/schema.js';
import { LateOrdersService } from '../src/orders/late-orders.service.js';
import { StockService } from '../src/restaurants/stock.service.js';
import { createTestApp, listenLocally, tokenFor } from './support/app.js';
import {
  addDish,
  addOrder,
  addOwner,
  addPayment,
  addRestaurant,
  addUser,
  openTestDb,
  resetDb,
} from './support/db.js';
import { TEST_PROVIDER } from './support/test-provider.js';

const { webhookSecret: secret } = TEST_PROVIDER;

describe('Late orders', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let lateOrders: LateOrdersService;
  let ownerId: number;
  let restaurantId: number;
  let customerId: number;
  let dishId: number;

  beforeAll(async () => {
    app = await createTestApp();
    // One open port for all requests, so they really overlap.
    await listenLocally(app);
    lateOrders = app.get(LateOrdersService);
  });
  beforeEach(async () => {
    await resetDb(db);
    ownerId = await addOwner(db);
    restaurantId = await addRestaurant(db, { ownerId });
    customerId = await addUser(db);
    dishId = await addDish(db, { restaurantId, quantity: 5 });
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  /** An order for 2 limited dishes that got its status some minutes ago. */
  // And a second: the clocks of the app and the database differ a little.
  const orderFrom = async (
    minutesAgo: number,
    status: 'pending_payment' | 'paid' | 'accepted' = 'pending_payment',
  ) => {
    const id = await addOrder(db, {
      customerId,
      restaurantId,
      status,
      items: [{ dishId, quantity: 2, tookStock: true }],
    });
    await db
      .update(orders)
      .set({
        statusChangedAt: sql`now() - make_interval(mins => ${minutesAgo}, secs => 1)`,
      })
      .where(eq(orders.id, id));
    return id;
  };
  const statuses = async () => {
    const rows = await db.select().from(orders).orderBy(asc(orders.id));
    return rows.map(({ status }) => status);
  };
  const left = async () => {
    const [dish] = await db.select().from(dishes);
    return dish.quantity;
  };
  /** The provider tells us that the customer paid. */
  const pay = (orderId: number) => {
    const { body, headers } = signWebhook({
      scheme: 'standard',
      secret,
      payload: {
        type: 'payment.succeeded',
        timestamp: new Date().toISOString(),
        data: {
          id: `pay_${orderId}`,
          amount: 49800,
          currency: 'INR',
          reference: String(orderId),
          status: 'succeeded',
        },
      },
    });
    return request(app.getHttpServer())
      .post('/webhooks/payments')
      .set(headers)
      .send(body)
      .expect(200);
  };
  const paymentStatuses = async () => {
    const rows = await db.select().from(payments);
    return rows.map(({ status }) => status);
  };

  it('cancels an order that is unpaid for 15 minutes, and returns its dishes', async () => {
    await orderFrom(15);

    expect(await lateOrders.cancelUnpaid()).toBe(1);

    expect(await statuses()).toEqual(['cancelled']);
    expect(await left()).toBe(7);
  });

  it('leaves an order of 14 minutes, and a paid one, alone', async () => {
    await orderFrom(14);
    await orderFrom(60, 'paid');

    expect(await lateOrders.cancelUnpaid()).toBe(0);

    expect(await statuses()).toEqual(['pending_payment', 'paid']);
    expect(await left()).toBe(5);
  });

  it('refunds a payment that arrives after the order expired', async () => {
    const id = await orderFrom(15);
    await lateOrders.cancelUnpaid();

    await pay(id);

    expect(await statuses()).toEqual(['cancelled']);
    expect(await paymentStatuses()).toEqual(['refund_pending']);
  });

  it('never keeps the money when paying and expiring at the same moment', async () => {
    const results = new Set<string>();
    for (let round = 0; round < 20; round++) {
      const id = await orderFrom(15);
      // Half of the rounds give the payment a small head start.
      const paying = pay(id);
      if (round % 2) await new Promise((resolve) => setTimeout(resolve, 4));
      await Promise.all([paying, lateOrders.cancelUnpaid()]);

      const [order] = await db.select().from(orders).where(eq(orders.id, id));
      const [payment] = await db
        .select()
        .from(payments)
        .where(eq(payments.orderId, id));
      results.add(`${order.status}, payment ${payment.status}`);
    }

    const allowed = [
      'paid, payment succeeded',
      'cancelled, payment refund_pending',
    ];
    expect([...results].filter((result) => !allowed.includes(result))).toEqual(
      [],
    );
  });

  it('goes on with the next order when one fails', async () => {
    const broken = await orderFrom(20);
    await orderFrom(20);
    const giveBack = app.get(StockService).giveBack.bind(app.get(StockService));
    vi.spyOn(app.get(StockService), 'giveBack').mockImplementation(
      (tx, orderId) =>
        orderId === broken
          ? Promise.reject(new Error('The database is gone'))
          : giveBack(tx, orderId),
    );

    expect(await lateOrders.cancelUnpaid()).toBe(1);

    // The failed one is as before, for the next run.
    expect(await statuses()).toEqual(['pending_payment', 'cancelled']);
    expect(await left()).toBe(7);
  });

  it('cancels 250 late orders in one run', async () => {
    const rows = await db
      .insert(orders)
      .values(
        Array.from({ length: 250 }, () => ({
          customerId,
          restaurantId,
          totalPaise: 24900,
          deliveryAddress: '1 Test Street',
          statusChangedAt: sql`now() - interval '1 hour'`,
        })),
      )
      .returning({ id: orders.id });
    await db.insert(orderItems).values(
      rows.map(({ id }) => ({
        orderId: id,
        dishId,
        name: 'Biryani',
        pricePaise: 24900,
        quantity: 1,
        tookStock: true,
      })),
    );

    expect(await lateOrders.cancelUnpaid()).toBe(250);

    expect(new Set(await statuses())).toEqual(new Set(['cancelled']));
    expect(await left()).toBe(255);
  });

  it('cancels each order once when two runs overlap', async () => {
    for (let i = 0; i < 10; i++) await orderFrom(15);

    const [a, b] = await Promise.all([
      lateOrders.cancelUnpaid(),
      lateOrders.cancelUnpaid(),
    ]);

    expect(a + b).toBe(10);
    expect(await left()).toBe(25);
  });

  describe('that the restaurant ignores', () => {
    const paidFrom = async (minutesAgo: number) => {
      const orderId = await orderFrom(minutesAgo, 'paid');
      await addPayment(db, { orderId, amountPaise: 49800 });
      return orderId;
    };

    it('cancels and refunds an order the restaurant ignored for 10 minutes', async () => {
      await paidFrom(10);

      expect(await lateOrders.cancelUnanswered()).toBe(1);

      expect(await statuses()).toEqual(['cancelled']);
      expect(await paymentStatuses()).toEqual(['refund_pending']);
      expect(await left()).toBe(7);
    });

    it('leaves an order that was paid 9 minutes ago, and an unpaid one, alone', async () => {
      await paidFrom(9);
      await orderFrom(60);

      expect(await lateOrders.cancelUnanswered()).toBe(0);

      expect(await statuses()).toEqual(['paid', 'pending_payment']);
    });

    it('counts the 10 minutes from the payment, not from the order', async () => {
      const id = await orderFrom(14);
      await db
        .update(orders)
        .set({ createdAt: sql`now() - interval '14 minutes'` });
      await pay(id);

      expect(await lateOrders.cancelUnanswered()).toBe(0);

      expect(await statuses()).toEqual(['paid']);
    });

    it('leaves an accepted order alone, however old', async () => {
      await orderFrom(600, 'accepted');

      expect(await lateOrders.cancelUnanswered()).toBe(0);

      expect(await statuses()).toEqual(['accepted']);
    });

    it('lets only one win when the restaurant accepts at the same moment', async () => {
      const owner = await tokenFor(app, ownerId);
      const accept = async (id: number) => {
        const { status } = await request(app.getHttpServer())
          .post(`/restaurants/${restaurantId}/orders/${id}/accept`)
          .set('Authorization', `Bearer ${owner}`);
        return status;
      };
      const results = new Set<string>();
      for (let round = 0; round < 20; round++) {
        const id = await paidFrom(10);
        const accepting = accept(id);
        // Half of the rounds give the restaurant a small head start.
        if (round % 2) await new Promise((resolve) => setTimeout(resolve, 4));
        const [answer] = await Promise.all([
          accepting,
          lateOrders.cancelUnanswered(),
        ]);

        const [order] = await db.select().from(orders).where(eq(orders.id, id));
        const [payment] = await db
          .select()
          .from(payments)
          .where(eq(payments.orderId, id));
        results.add(`${answer}, ${order.status}, ${payment.status}`);
      }

      const allowed = [
        '200, accepted, succeeded',
        '409, cancelled, refund_pending',
      ];
      expect(
        [...results].filter((result) => !allowed.includes(result)),
      ).toEqual([]);
    });
  });
});
