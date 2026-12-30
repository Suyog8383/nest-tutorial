import { Logger } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { signWebhook } from '@nestjs/webhooks/testing';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { orders, payments } from '../src/db/schema.js';
import { OrdersService } from '../src/orders/orders.service.js';
import { createTestApp, listenLocally } from './support/app.js';
import {
  addOrder,
  addOwner,
  addRestaurant,
  addUser,
  openTestDb,
  resetDb,
} from './support/db.js';
import { TEST_PROVIDER } from './support/test-provider.js';

const MINUTE = 60_000;
const { webhookSecret: secret } = TEST_PROVIDER;

describe('Payment webhooks', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let orderId: number;

  beforeAll(async () => {
    // Rate limits are on: the provider must not run into them.
    app = await createTestApp({ throttle: true });
    await listenLocally(app);
  });
  beforeEach(async () => {
    await resetDb(db);
    const restaurantId = await addRestaurant(db, {
      ownerId: await addOwner(db),
    });
    orderId = await addOrder(db, {
      customerId: await addUser(db),
      restaurantId,
    });
  });
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const event = (
    type = 'payment.succeeded',
    reference = String(orderId),
    { id = 'pay_1', amount = 24900 } = {},
  ) => ({
    type,
    timestamp: new Date().toISOString(),
    data: {
      id,
      amount,
      currency: 'INR',
      reference,
      status: 'succeeded',
    },
  });
  /** Signs like the provider does. */
  const sign = (
    payload: object = event(),
    options: { secret?: string; timestamp?: Date } = {},
  ) =>
    signWebhook({
      scheme: 'standard',
      secret,
      payload,
      ...options,
    });
  const send = ({ body, headers }: ReturnType<typeof sign>) =>
    request(app.getHttpServer())
      .post('/webhooks/payments')
      .set(headers)
      .send(body);
  const paid = (options: { id?: string; amount?: number } = {}) =>
    sign(event('payment.succeeded', undefined, options));
  const setOrder = (status: 'cancelled' | 'accepted') =>
    db.update(orders).set({ status }).where(eq(orders.id, orderId));
  const savedPayments = () =>
    db
      .select({
        id: payments.providerPaymentId,
        amount: payments.amountPaise,
        status: payments.status,
      })
      .from(payments)
      .orderBy(payments.id);
  const statusOfOrder = async () => {
    const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
    return row.status;
  };

  it('accepts an event signed with our secret', async () => {
    const { body } = await send(sign()).expect(200);

    expect(body).toEqual({ received: true });
  });

  it('answers 401 without a signature, and with a wrong secret', async () => {
    const { body, headers } = sign();
    const unsigned = { ...headers };
    delete unsigned['webhook-signature'];
    const otherKey = `whsec_${btoa('somebody else made this one up..')}`;

    const a = await send({ body, headers: unsigned }).expect(401);
    const b = await send(sign(event(), { secret: otherKey })).expect(401);

    // The answer doesn't help a forger: it never says what was wrong.
    expect(a.body).toEqual(b.body);
  });

  it('answers 401 when one byte of the body was changed after signing', async () => {
    const { body, headers } = sign();
    const cheaper = body.replace('24900', '14900');
    expect(cheaper).not.toBe(body);

    await send({ body: cheaper, headers }).expect(401);
  });

  it('checks the exact bytes, not the parsed JSON', async () => {
    const { body, headers } = sign();

    await send({ body: body.replace('{', '{ '), headers }).expect(401);
  });

  it('answers 401 for a signed event older than 5 minutes', async () => {
    const at = (age: number) => ({ timestamp: new Date(Date.now() - age) });

    await send(sign(event(), at(4 * MINUTE))).expect(200);
    await send(sign(event(), at(6 * MINUTE))).expect(401);
  });

  it('answers 200 to an event it does not know, and changes nothing', async () => {
    await send(sign(event('payment.disputed'))).expect(200);
    await send(sign({ type: 'customer.created' })).expect(200);

    expect(await statusOfOrder()).toBe('pending_payment');
  });

  it.each(['invoice-7', '', '-1', '99999999999'])(
    'answers 200 to an event whose reference is %j, not an order id',
    async (reference) => {
      await send(sign(event('payment.succeeded', reference))).expect(200);

      expect(await statusOfOrder()).toBe('pending_payment');
    },
  );

  it('reports a payment it cannot read as an error, with its id', async () => {
    const error = vi.spyOn(Logger.prototype, 'error');
    const { data, ...rest } = event();

    await send(sign({ ...rest, data: { ...data, currency: 'USD' } }));
    await send(sign(event('payment.disputed')));

    expect(error.mock.calls.map(([message]) => String(message))).toEqual([
      expect.stringContaining('"pay_1"'),
    ]);
    error.mockRestore();
  });

  it('has no rate limit, because the provider sends many at once', async () => {
    for (let i = 0; i < 101; i++) await send(sign()).expect(200);
  });

  it('marks the order paid, and records when', async () => {
    const [before] = await db.select().from(orders);

    await send(paid()).expect(200);

    const [after] = await db.select().from(orders);
    expect(after.status).toBe('paid');
    expect(after.statusChangedAt.getTime()).toBeGreaterThan(
      before.statusChangedAt.getTime(),
    );
    expect(await savedPayments()).toEqual([
      { id: 'pay_1', amount: 24900, status: 'succeeded' },
    ]);
  });

  it('changes nothing when the payment failed', async () => {
    await send(sign(event('payment.failed'))).expect(200);

    expect(await statusOfOrder()).toBe('pending_payment');
    expect(await savedPayments()).toEqual([]);
  });

  it('changes nothing when one event arrives twice', async () => {
    const message = paid();
    await send(message).expect(200);
    await setOrder('accepted');

    await send(message).expect(200);

    expect(await statusOfOrder()).toBe('accepted');
    expect(await savedPayments()).toHaveLength(1);
  });

  it('pays once when one event arrives 5 times at once', async () => {
    for (let round = 0; round < 10; round++) {
      await db.delete(payments);
      await db.update(orders).set({ status: 'pending_payment' });
      const message = paid();

      const answers = await Promise.all(
        Array.from({ length: 5 }, () => send(message)),
      );

      expect(answers.map(({ status }) => status)).toEqual(Array(5).fill(200));
      expect(await statusOfOrder()).toBe('paid');
      expect(await savedPayments()).toEqual([
        { id: 'pay_1', amount: 24900, status: 'succeeded' },
      ]);
    }
  });

  it('pays once when two different events report the same payment', async () => {
    for (let round = 0; round < 10; round++) {
      await db.delete(payments);
      await db.update(orders).set({ status: 'pending_payment' });

      await Promise.all([send(paid()).expect(200), send(paid()).expect(200)]);
      await send(paid()).expect(200);

      expect(await savedPayments()).toEqual([
        { id: 'pay_1', amount: 24900, status: 'succeeded' },
      ]);
    }
  });

  it('keeps the money for refund when the order was cancelled meanwhile', async () => {
    await setOrder('cancelled');

    await send(paid()).expect(200);

    expect(await statusOfOrder()).toBe('cancelled');
    expect(await savedPayments()).toEqual([
      { id: 'pay_1', amount: 24900, status: 'refund_pending' },
    ]);
  });

  it('keeps a second payment for a paid order for refund', async () => {
    await send(paid()).expect(200);

    await send(paid({ id: 'pay_2' })).expect(200);

    expect(await statusOfOrder()).toBe('paid');
    expect(await savedPayments()).toEqual([
      { id: 'pay_1', amount: 24900, status: 'succeeded' },
      { id: 'pay_2', amount: 24900, status: 'refund_pending' },
    ]);
  });

  it.each([24899, 24901])(
    'keeps a payment of %d paise for refund, and an order of 24900 unpaid',
    async (amount) => {
      await send(paid({ amount })).expect(200);

      expect(await statusOfOrder()).toBe('pending_payment');
      expect(await savedPayments()).toEqual([
        { id: 'pay_1', amount, status: 'refund_pending' },
      ]);
    },
  );

  it('answers 200 for an order that does not exist', async () => {
    await send(sign(event('payment.succeeded', '999'))).expect(200);

    expect(await savedPayments()).toEqual([]);
  });

  it('answers 500 and forgets the event when saving fails, so a retry works', async () => {
    const message = paid();
    vi.spyOn(app.get(OrdersService), 'markPaid').mockRejectedValueOnce(
      new Error('The database is gone'),
    );

    await send(message).expect(500);
    expect(await savedPayments()).toEqual([]);
    expect(await statusOfOrder()).toBe('pending_payment');

    await send(message).expect(200);
    expect(await statusOfOrder()).toBe('paid');
  });
});
