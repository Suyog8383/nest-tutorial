import type { INestApplication } from '@nestjs/common';
import { signWebhook } from '@nestjs/webhooks/testing';
import { asc, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { dishes, orderItems, orders, payments } from '../src/db/schema.js';
import { LateOrdersService } from '../src/orders/late-orders.service.js';
import { StockService } from '../src/restaurants/stock.service.js';
import { createTestApp, listenLocally } from './support/app.js';
import {
  addDish,
  addOrder,
  addOwner,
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
    restaurantId = await addRestaurant(db, { ownerId: await addOwner(db) });
    customerId = await addUser(db);
    dishId = await addDish(db, { restaurantId, quantity: 5 });
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  /** An order for 2 limited dishes that got its status some minutes ago. */
  const orderFrom = async (
    minutesAgo: number,
    status: 'pending_payment' | 'paid' = 'pending_payment',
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
        statusChangedAt: sql`now() - make_interval(mins => ${minutesAgo})`,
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
});
