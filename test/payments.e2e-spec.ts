import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { FakeProvider } from '../fake-provider/server.js';
import { orders } from '../src/db/schema.js';
import { createTestApp, listenLocally, tokenFor } from './support/app.js';
import {
  addOrder,
  addOwner,
  addPayment,
  addRestaurant,
  addUser,
  openTestDb,
  resetDb,
} from './support/db.js';
import { startTestProvider } from './support/provider.js';

describe('Payments', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let provider: FakeProvider;
  let customerId: number;
  let restaurantId: number;
  let token: string;

  beforeAll(async () => {
    app = await createTestApp();
    await listenLocally(app);
  });
  beforeEach(async () => {
    await resetDb(db);
    // A new one each time: like our tables, it starts empty.
    provider = await startTestProvider(app);
    restaurantId = await addRestaurant(db, { ownerId: await addOwner(db) });
    customerId = await addUser(db);
    token = await tokenFor(app, customerId);
  });
  afterEach(() => provider.close());
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const pay = (orderId: number, as = token) =>
    request(app.getHttpServer())
      .post(`/orders/${orderId}/payment`)
      .set('Authorization', `Bearer ${as}`);
  const newOrder = () => addOrder(db, { customerId, restaurantId });
  const statusOf = async (id: number) => {
    const [row] = await db.select().from(orders).where(eq(orders.id, id));
    return row.status;
  };

  it('gives the customer a payment page for the order total', async () => {
    const id = await newOrder();

    const { body } = await pay(id).expect(200);

    const [payment] = provider.payments.values();
    expect(payment).toMatchObject({
      amount: 24900,
      currency: 'INR',
      reference: String(id),
      status: 'requires_payment',
    });
    expect(body).toEqual({
      paymentId: payment.id,
      checkoutUrl: payment.checkoutUrl,
    });
    const page = await fetch(payment.checkoutUrl);
    expect(await page.text()).toContain('₹249.00');
    // Opening the page is not paying.
    expect(await statusOf(id)).toBe('pending_payment');
  });

  it('gives the same payment when asked twice, or twice at the same moment', async () => {
    const id = await newOrder();

    const [a, b] = await Promise.all([pay(id), pay(id)]);
    const c = await pay(id).expect(200);

    expect(a.status).toBe(200);
    expect(b.body).toEqual(a.body);
    expect(c.body).toEqual(a.body);
    expect(provider.payments.size).toBe(1);
  });

  it('tries again when the provider fails once', async () => {
    provider.failNext(1);

    await pay(await newOrder()).expect(200);

    expect(provider.payments.size).toBe(1);
  });

  it('makes one payment when the first answer gets lost', async () => {
    provider.loseNextAnswer();

    await pay(await newOrder()).expect(200);

    expect(provider.payments.size).toBe(1);
  });

  it('answers 502 while the provider is down', async () => {
    const id = await newOrder();
    provider.failNext(3);

    const { body } = await pay(id).expect(502);

    expect(JSON.stringify(body)).not.toMatch(/127\.0\.0\.1|4010|Bearer/);
    expect(await statusOf(id)).toBe('pending_payment');
    // Three tries were used up, so the next request works.
    await pay(id).expect(200);
  });

  it('answers 502 when nothing answers at the provider', async () => {
    const id = await newOrder();
    await provider.close();

    await pay(id).expect(502);
  });

  it.each(['paid', 'cancelled'] as const)(
    'answers 409 for an order that is %s',
    async (status) => {
      const id = await addOrder(db, { customerId, restaurantId, status });

      await pay(id).expect(409);

      expect(provider.payments.size).toBe(0);
    },
  );

  it("answers the same 404 for somebody else's order and a missing one", async () => {
    const otherId = await addUser(db, { email: 'other@example.com' });
    const theirs = await addOrder(db, { customerId: otherId, restaurantId });

    const a = await pay(theirs).expect(404);
    const b = await pay(999).expect(404);

    expect(a.body).toEqual(b.body);
    expect(a.body).toMatchObject({ message: 'Order not found' });
    expect(provider.payments.size).toBe(0);
  });

  it.each(['restaurant_owner', 'driver', 'admin'] as const)(
    'answers 403 for role %s',
    async (role) => {
      const userId = await addUser(db, { email: 'other@example.com', role });

      await pay(await newOrder(), await tokenFor(app, userId)).expect(403);
    },
  );

  /** Presses a button on the provider's page, like the customer. */
  const press = async (orderId: number, button: 'pay' | 'decline') => {
    const { body } = await pay(orderId).expect(200);
    const { checkoutUrl } = body as { checkoutUrl: string };
    await fetch(`${checkoutUrl}/${button}`, { method: 'POST' });
  };
  const history = (orderId: number, as = token) =>
    request(app.getHttpServer())
      .get(`/orders/${orderId}/payments`)
      .set('Authorization', `Bearer ${as}`);

  it('marks the order paid after the customer pays on the page', async () => {
    const id = await newOrder();

    await press(id, 'pay');

    await vi.waitFor(async () => expect(await statusOf(id)).toBe('paid'));
    const { body } = await history(id).expect(200);
    expect(body).toMatchObject({
      items: [{ amountPaise: 24900, status: 'succeeded' }],
    });
    await pay(id).expect(409);
  });

  it('leaves the order unpaid when the card is declined, and lets the customer pay later', async () => {
    const id = await newOrder();

    await press(id, 'decline');
    await press(id, 'pay');

    await vi.waitFor(async () => expect(await statusOf(id)).toBe('paid'));
    const { body } = await history(id).expect(200);
    expect((body as { items: object[] }).items).toHaveLength(1);
  });

  it("lists my order's payments, newest first, without the provider's id", async () => {
    const id = await newOrder();
    await addPayment(db, { orderId: id });
    await addPayment(db, { orderId: id, status: 'refund_pending' });
    await addPayment(db, { orderId: await newOrder() });

    const { body } = await history(id).expect(200);

    const createdAt = expect.any(String) as string;
    expect(body).toEqual({
      items: [
        { amountPaise: 24900, status: 'refund_pending', createdAt },
        { amountPaise: 24900, status: 'succeeded', createdAt },
      ],
    });
  });

  it("answers the same 404 for the payments of somebody else's order and a missing one", async () => {
    const otherId = await addUser(db, { email: 'other@example.com' });
    const theirs = await addOrder(db, { customerId: otherId, restaurantId });

    const a = await history(theirs).expect(404);
    const b = await history(999).expect(404);

    expect(a.body).toEqual(b.body);
  });
});
