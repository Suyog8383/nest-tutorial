import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { dishes, orderItems, orders } from '../src/db/schema.js';
import { createTestApp, tokenFor } from './support/app.js';
import {
  addDish,
  addOrder,
  addOwner,
  addRestaurant,
  addUser,
  openTestDb,
  resetDb,
} from './support/db.js';

describe('Customer orders', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let customerId: number;
  let ownerId: number;
  let restaurantId: number;
  let token: string;

  beforeAll(async () => {
    app = await createTestApp();
  });
  beforeEach(async () => {
    await resetDb(db);
    ownerId = await addOwner(db);
    restaurantId = await addRestaurant(db, { ownerId });
    customerId = await addUser(db);
    token = await tokenFor(app, customerId);
  });
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const send = (
    method: 'get' | 'post',
    path: string,
    body?: object,
    as = token,
  ) =>
    request(app.getHttpServer())
      [method](path)
      .set('Authorization', `Bearer ${as}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const place = (items: object[], changes: object = {}) =>
    send('post', '/orders', {
      restaurantId,
      items,
      deliveryAddress: '1 Test Street',
      ...changes,
    });
  const quantityOf = async (id: number) => {
    const [row] = await db.select().from(dishes).where(eq(dishes.id, id));
    return row.quantity;
  };

  it('places an order with the total and prices from the database', async () => {
    const naan = await addDish(db, {
      restaurantId,
      name: 'Naan',
      pricePaise: 4500,
    });
    const biryani = await addDish(db, { restaurantId, pricePaise: 24900 });

    const { body } = await place([
      { dishId: biryani, quantity: 1 },
      { dishId: naan, quantity: 2 },
    ]).expect(201);

    expect(body).toEqual({
      id: 1,
      restaurant: { id: restaurantId, name: 'Test Kitchen', city: 'Pune' },
      status: 'pending_payment',
      items: [
        { dishId: biryani, name: 'Biryani', pricePaise: 24900, quantity: 1 },
        { dishId: naan, name: 'Naan', pricePaise: 4500, quantity: 2 },
      ],
      totalPaise: 33900,
      deliveryAddress: '1 Test Street',
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/) as string,
    });
    const [row] = await db.select().from(orders);
    expect(row).toMatchObject({ customerId, driverId: null });
    const read = await send('get', '/orders/1').expect(200);
    expect(read.body).toEqual(body);
  });

  it('takes the quantity of limited dishes and leaves unlimited ones', async () => {
    const limited = await addDish(db, { restaurantId, quantity: 5 });
    const unlimited = await addDish(db, { restaurantId, name: 'Naan' });

    await place([
      { dishId: limited, quantity: 5 },
      { dishId: unlimited, quantity: 2 },
    ]).expect(201);

    expect(await quantityOf(limited)).toBe(0);
    expect(await quantityOf(unlimited)).toBeNull();
    const items = await db
      .select({ tookStock: orderItems.tookStock })
      .from(orderItems)
      .orderBy(asc(orderItems.id));
    expect(items).toEqual([{ tookStock: true }, { tookStock: false }]);
  });

  it('changes nothing when one dish of the order is sold out', async () => {
    const first = await addDish(db, { restaurantId, quantity: 5 });
    const soldOut = await addDish(db, {
      restaurantId,
      name: 'Kulfi',
      quantity: 1,
    });

    const { body } = await place([
      { dishId: first, quantity: 2 },
      { dishId: soldOut, quantity: 2 },
    ]).expect(409);

    expect(body).toMatchObject({ message: 'Not enough left of Kulfi' });
    expect(await quantityOf(first)).toBe(5);
    expect(await quantityOf(soldOut)).toBe(1);
    expect(await db.$count(orders)).toBe(0);
  });

  it('returns the stock when saving the order fails', async () => {
    const dishId = await addDish(db, { restaurantId, quantity: 5 });
    // The app checks everything first, so break the last step on purpose.
    await db.execute(
      'alter table order_items add constraint test_break check (quantity < 2)',
    );
    try {
      await place([{ dishId, quantity: 2 }]).expect(500);
    } finally {
      await db.execute('alter table order_items drop constraint test_break');
    }

    expect(await quantityOf(dishId)).toBe(5);
    expect(await db.$count(orders)).toBe(0);
  });

  it('keeps the old name and price after the dish is changed or deleted', async () => {
    const changed = await addDish(db, { restaurantId });
    const deleted = await addDish(db, { restaurantId, name: 'Naan' });
    const { body } = await place([
      { dishId: changed, quantity: 1 },
      { dishId: deleted, quantity: 1 },
    ]).expect(201);

    await db
      .update(dishes)
      .set({ name: 'New name', pricePaise: 1 })
      .where(eq(dishes.id, changed));
    await db.delete(dishes).where(eq(dishes.id, deleted));

    const after = await send('get', '/orders/1').expect(200);
    const placed = body as { items: object[] };
    expect(after.body).toEqual({
      ...placed,
      items: [placed.items[0], { ...placed.items[1], dishId: null }],
    });
  });

  it('handles a total above 2,147,483,647 paise', async () => {
    const items: object[] = [];
    for (let i = 0; i < 11; i++) {
      const dishId = await addDish(db, {
        restaurantId,
        name: `Feast ${i}`,
        pricePaise: 10_000_000,
      });
      items.push({ dishId, quantity: 20 });
    }

    const { body } = await place(items).expect(201);

    expect(body).toMatchObject({ totalPaise: 2_200_000_000 });
  });

  it('answers 404 for a pending or missing restaurant', async () => {
    const pending = await addRestaurant(db, { ownerId, status: 'pending' });
    const dishId = await addDish(db, { restaurantId: pending });
    const items = [{ dishId, quantity: 1 }];

    const a = await place(items, { restaurantId: pending }).expect(404);
    const b = await place(items, { restaurantId: 999 }).expect(404);

    expect(a.body).toMatchObject({ message: 'Restaurant not found' });
    expect(a.body).toEqual(b.body);
  });

  it('answers 404 for a dish of another restaurant', async () => {
    const other = await addRestaurant(db, { ownerId });
    const dishId = await addDish(db, { restaurantId: other, quantity: 5 });

    const { body } = await place([{ dishId, quantity: 1 }]).expect(404);

    expect(body).toMatchObject({ message: 'Dish not found' });
    expect(await quantityOf(dishId)).toBe(5);
  });

  it('answers 409 for a dish that is not available', async () => {
    const dishId = await addDish(db, { restaurantId, isAvailable: false });

    await place([{ dishId, quantity: 1 }]).expect(409);
  });

  it('lists only my orders, newest first, page by page', async () => {
    const mine = { customerId, restaurantId };
    const first = await addOrder(db, { ...mine, items: [{ name: 'One' }] });
    const second = await addOrder(db, { ...mine, items: [{ name: 'Two' }] });
    const third = await addOrder(db, {
      ...mine,
      items: [{ name: 'Three' }, { name: 'Four' }],
    });
    const otherId = await addUser(db, { email: 'other@example.com' });
    await addOrder(db, { customerId: otherId, restaurantId });

    const page1 = await send('get', '/orders?limit=2').expect(200);
    const page2 = await send('get', `/orders?limit=2&after=${second}`).expect(
      200,
    );

    expect(page1.body).toMatchObject({
      items: [
        { id: third, items: [{ name: 'Three' }, { name: 'Four' }] },
        { id: second, items: [{ name: 'Two' }] },
      ],
      nextCursor: second,
    });
    expect(page2.body).toMatchObject({
      items: [{ id: first, items: [{ name: 'One' }] }],
      nextCursor: null,
    });
  });

  it("answers the same 404 for somebody else's order and a missing one", async () => {
    const otherId = await addUser(db, { email: 'other@example.com' });
    const theirs = await addOrder(db, { customerId: otherId, restaurantId });

    const a = await send('get', `/orders/${theirs}`).expect(404);
    const b = await send('get', '/orders/999').expect(404);

    expect(a.body).toEqual(b.body);
  });

  it.each(['restaurant_owner', 'driver', 'admin'] as const)(
    'answers 403 for role %s',
    async (role) => {
      const userId = await addUser(db, { email: 'staff@example.com', role });
      const as = await tokenFor(app, userId);

      await send('post', '/orders', {}, as).expect(403);
      await send('get', '/orders', undefined, as).expect(403);
      await send('get', '/orders/1', undefined, as).expect(403);
    },
  );

  const line = { dishId: 1, quantity: 1 };
  it.each([
    ['no items', { items: [] }],
    [
      '51 items',
      {
        items: Array.from({ length: 51 }, (_, i) => ({
          ...line,
          dishId: i + 1,
        })),
      },
    ],
    ['quantity 0', { items: [{ dishId: 1, quantity: 0 }] }],
    ['quantity 21', { items: [{ dishId: 1, quantity: 21 }] }],
    ['quantity 1.5', { items: [{ dishId: 1, quantity: 1.5 }] }],
    ['one dish twice', { items: [line, line] }],
    ['no address', { deliveryAddress: undefined }],
    ['a price', { items: [{ ...line, pricePaise: 1 }] }],
    ['a status', { status: 'paid' }],
  ])('answers 400 for %s', async (_, changes) => {
    await addDish(db, { restaurantId });

    await place([line], changes).expect(400);

    expect(await db.$count(orders)).toBe(0);
  });
});
