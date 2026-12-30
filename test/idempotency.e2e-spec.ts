import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { dishes, orders } from '../src/db/schema.js';
import { OrdersRepository } from '../src/orders/orders.repository.js';
import { StockService } from '../src/restaurants/stock.service.js';
import { createTestApp, listenLocally, tokenFor } from './support/app.js';
import {
  addDish,
  addOwner,
  addRestaurant,
  addUser,
  openTestDb,
  resetDb,
} from './support/db.js';

describe('Placing an order again with the same key', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let customer: string;
  let restaurantId: number;
  let dishId: number;

  beforeAll(async () => {
    app = await createTestApp();
    await listenLocally(app);
  });
  beforeEach(async () => {
    await resetDb(db);
    restaurantId = await addRestaurant(db, { ownerId: await addOwner(db) });
    customer = await tokenFor(app, await addUser(db));
    dishId = await addDish(db, { restaurantId, quantity: 10 });
  });
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const place = (
    key: string | null,
    { quantity = 1, token = customer, to = app } = {},
  ) => {
    const call = request(to.getHttpServer())
      .post('/orders')
      .set('Authorization', `Bearer ${token}`);
    if (key !== null) call.set('Idempotency-Key', key);
    return call.send({
      restaurantId,
      items: [{ dishId, quantity }],
      deliveryAddress: '1 Test Street',
    });
  };
  const stock = async () => {
    const [row] = await db.select().from(dishes).where(eq(dishes.id, dishId));
    return row.quantity;
  };

  it('answers 400 without a key', async () => {
    const { body } = await place(null).expect(400);

    expect(body).toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
    expect(await db.$count(orders)).toBe(0);
  });

  it('gives the same order for the same key, and takes the stock once', async () => {
    const key = randomUUID();

    const first = await place(key).expect(201);
    const second = await place(key).expect(201);

    expect(second.body).toEqual(first.body);
    expect(first.headers).not.toHaveProperty('idempotent-replayed');
    expect(second.headers).toHaveProperty('idempotent-replayed', 'true');
    expect(await db.$count(orders)).toBe(1);
    expect(await stock()).toBe(9);
  });

  it('makes a new order for a new key', async () => {
    await place(randomUUID()).expect(201);
    await place(randomUUID()).expect(201);

    expect(await db.$count(orders)).toBe(2);
  });

  it('makes one order when the same request arrives 5 times at once', async () => {
    for (let round = 1; round <= 5; round++) {
      const key = randomUUID();

      const answers = await Promise.all(
        Array.from({ length: 5 }, () => place(key)),
      );

      const accepted = answers.filter(({ status }) => status === 201);
      const early = answers.filter(({ status }) => status === 409);
      expect(accepted.length).toBeGreaterThanOrEqual(1);
      expect(accepted.length + early.length).toBe(5);
      for (const answer of early) {
        expect(answer.body).toMatchObject({ code: 'IDEMPOTENCY_KEY_IN_USE' });
        expect(answer.headers).toHaveProperty('retry-after', '1');
      }
      // Asking again later gives the order.
      const { body } = await place(key).expect(201);
      expect(body).toEqual(accepted[0].body);
      expect(await db.$count(orders)).toBe(round);
      expect(await stock()).toBe(10 - round);
    }
  });

  it('answers 422 for the same key with another order', async () => {
    const key = randomUUID();
    await place(key).expect(201);

    const { body } = await place(key, { quantity: 2 }).expect(422);

    expect(body).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    expect(await db.$count(orders)).toBe(1);
  });

  it('keeps the keys of two customers apart', async () => {
    const id = await addUser(db, { email: 'other@example.com' });
    const other = await tokenFor(app, id);

    const mine = await place('1').expect(201);
    const theirs = await place('1', { token: other }).expect(201);

    expect(theirs.body).not.toEqual(mine.body);
    expect(await db.$count(orders, eq(orders.customerId, id))).toBe(1);
  });

  it('repeats a 409 for the same key, and accepts a new key after a restock', async () => {
    const key = randomUUID();
    await db.update(dishes).set({ quantity: 0 });
    const first = await place(key).expect(409);
    await db.update(dishes).set({ quantity: 10 });

    const second = await place(key).expect(409);
    expect(second.body).toEqual(first.body);

    await place(randomUUID()).expect(201);
  });

  it('runs again with the same key after an error on our side', async () => {
    const key = randomUUID();
    vi.spyOn(app.get(StockService), 'take').mockRejectedValueOnce(
      new Error('The database is gone'),
    );
    await place(key).expect(500);

    await place(key).expect(201);

    expect(await db.$count(orders)).toBe(1);
  });

  it('makes one order when reading the saved order fails once', async () => {
    const key = randomUUID();
    vi.spyOn(app.get(OrdersRepository), 'findOne').mockRejectedValueOnce(
      new Error('The database is gone'),
    );
    await place(key).expect(500);

    await place(key).expect(201);

    expect(await db.$count(orders)).toBe(1);
    expect(await stock()).toBe(9);
  });

  it('remembers the key after a restart', async () => {
    const key = randomUUID();
    const first = await place(key).expect(201);

    // A new app knows nothing except what is in the database.
    const restarted = await createTestApp();
    try {
      const second = await place(key, { to: restarted }).expect(201);
      expect(second.body).toEqual(first.body);
    } finally {
      await restarted.close();
    }
    expect(await db.$count(orders)).toBe(1);
  });
});
