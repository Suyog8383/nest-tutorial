import type { INestApplication } from '@nestjs/common';
import { signWebhook } from '@nestjs/webhooks/testing';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { orders } from '../src/db/schema.js';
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

const MINUTE = 60_000;
const { webhookSecret: secret } = TEST_PROVIDER;

describe('Payment webhooks', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let orderId: number;

  beforeAll(async () => {
    // Rate limits are on: the provider must not run into them.
    app = await createTestApp({ throttle: true });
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

  const event = (type = 'payment.succeeded', reference = String(orderId)) => ({
    type,
    timestamp: new Date().toISOString(),
    data: {
      id: 'pay_1',
      amount: 24900,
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

  it('has no rate limit, because the provider sends many at once', async () => {
    for (let i = 0; i < 101; i++) await send(sign()).expect(200);
  });
});
