import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { dishes, orders } from '../src/db/schema.js';
import { OrdersService } from '../src/orders/orders.service.js';
import { createTestApp, listenLocally, tokenFor } from './support/app.js';
import {
  addDish,
  addOrder,
  addOwner,
  addRestaurant,
  addUser,
  openTestDb,
  resetDb,
} from './support/db.js';

describe('Order status', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let customerId: number;
  let restaurantId: number;
  let customer: string;
  let admin: string;

  beforeAll(async () => {
    app = await createTestApp();
    await listenLocally(app);
  });
  beforeEach(async () => {
    await resetDb(db);
    restaurantId = await addRestaurant(db, { ownerId: await addOwner(db) });
    customerId = await addUser(db);
    customer = await tokenFor(app, customerId);
    admin = await tokenFor(
      app,
      await addUser(db, { email: 'admin@example.com', role: 'admin' }),
    );
  });
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const post = (path: string, token: string, body?: object) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const cancel = (id: number, token = customer) =>
    post(`/orders/${id}/cancel`, token);
  /** Places a real order, so the stock is really taken. */
  const place = async (items: object[]) => {
    const { body } = await post('/orders', customer, {
      restaurantId,
      items,
      deliveryAddress: '1 Test Street',
    }).expect(201);
    return (body as { id: number }).id;
  };
  const orderRow = async (id: number) => {
    const [row] = await db.select().from(orders).where(eq(orders.id, id));
    return row;
  };
  const quantityOf = async (id: number) => {
    const [row] = await db.select().from(dishes).where(eq(dishes.id, id));
    return row.quantity;
  };

  it('cancels an unpaid and a paid order, and returns the stock', async () => {
    const dishId = await addDish(db, { restaurantId, quantity: 5 });
    const unpaid = await place([{ dishId, quantity: 2 }]);
    const paid = await place([{ dishId, quantity: 3 }]);
    await db.update(orders).set({ status: 'paid' }).where(eq(orders.id, paid));
    expect(await quantityOf(dishId)).toBe(0);

    const { body } = await cancel(unpaid).expect(200);
    expect(body).toMatchObject({ id: unpaid, status: 'cancelled' });
    expect(await quantityOf(dishId)).toBe(2);

    await cancel(paid).expect(200);
    expect(await quantityOf(dishId)).toBe(5);
  });

  it.each([
    'accepted',
    'ready',
    'picked_up',
    'delivered',
    'cancelled',
    'rejected',
  ] as const)('answers 409 when cancelling a %s order', async (status) => {
    const dishId = await addDish(db, { restaurantId, quantity: 5 });
    const id = await addOrder(db, {
      customerId,
      restaurantId,
      status,
      items: [{ dishId, tookStock: true }],
    });

    await cancel(id).expect(409);

    expect((await orderRow(id)).status).toBe(status);
    expect(await quantityOf(dishId)).toBe(5);
  });

  it('returns stock once when cancelled twice at the same moment', async () => {
    const dishId = await addDish(db, { restaurantId, quantity: 5 });
    for (let round = 0; round < 10; round++) {
      const id = await place([{ dishId, quantity: 2 }]);

      const answers = await Promise.all([cancel(id), cancel(id)]);

      expect(answers.map((a) => a.status).toSorted((a, b) => a - b)).toEqual([
        200, 409,
      ]);
      expect(await quantityOf(dishId)).toBe(5);
    }
  });

  it('returns nothing to a dish that was unlimited when ordered', async () => {
    const dishId = await addDish(db, { restaurantId });
    const id = await place([{ dishId, quantity: 2 }]);
    await db.update(dishes).set({ quantity: 7 }).where(eq(dishes.id, dishId));

    await cancel(id).expect(200);

    expect(await quantityOf(dishId)).toBe(7);
  });

  it('leaves a dish unlimited when its limit was removed after ordering', async () => {
    const dishId = await addDish(db, { restaurantId, quantity: 5 });
    const id = await place([{ dishId, quantity: 2 }]);
    await db
      .update(dishes)
      .set({ quantity: null })
      .where(eq(dishes.id, dishId));

    await cancel(id).expect(200);

    expect(await quantityOf(dishId)).toBeNull();
  });

  it('cancels an order whose dish was deleted', async () => {
    const deleted = await addDish(db, { restaurantId, quantity: 5 });
    const kept = await addDish(db, { restaurantId, name: 'Naan', quantity: 5 });
    const id = await place([
      { dishId: deleted, quantity: 1 },
      { dishId: kept, quantity: 1 },
    ]);
    await db.delete(dishes).where(eq(dishes.id, deleted));

    await cancel(id).expect(200);

    expect(await quantityOf(kept)).toBe(5);
  });

  it("answers the same 404 when cancelling somebody else's order and a missing one", async () => {
    const otherId = await addUser(db, { email: 'other@example.com' });
    const theirs = await addOrder(db, { customerId: otherId, restaurantId });

    const a = await cancel(theirs).expect(404);
    const b = await cancel(999).expect(404);

    expect(a.body).toEqual(b.body);
    expect(a.body).toMatchObject({ message: 'Order not found' });
    expect((await orderRow(theirs)).status).toBe('pending_payment');
  });

  it('lets nobody mark an order paid by hand, not even an admin', async () => {
    const id = await addOrder(db, { customerId, restaurantId });

    await post(`/admin/orders/${id}/mark-paid`, admin).expect(404);

    expect((await orderRow(id)).status).toBe('pending_payment');
  });

  it.each(['restaurant_owner', 'driver', 'admin'] as const)(
    'answers 403 when role %s cancels as a customer',
    async (role) => {
      const userId = await addUser(db, { email: 'other@example.com', role });

      await cancel(1, await tokenFor(app, userId)).expect(403);
    },
  );

  it('lists all orders for an admin, by status when asked', async () => {
    const otherId = await addUser(db, { email: 'other@example.com' });
    const first = await addOrder(db, { customerId, restaurantId });
    const second = await addOrder(db, {
      customerId: otherId,
      restaurantId,
      status: 'paid',
    });
    const third = await addOrder(db, { customerId, restaurantId });
    const list = (query: string, token = admin) =>
      request(app.getHttpServer())
        .get(`/admin/orders${query}`)
        .set('Authorization', `Bearer ${token}`);

    const page1 = await list('?limit=2').expect(200);
    const page2 = await list(`?limit=2&after=${second}`).expect(200);
    const paid = await list('?status=paid').expect(200);

    expect(page1.body).toMatchObject({
      items: [{ id: third }, { id: second }],
      nextCursor: second,
    });
    expect(page2.body).toMatchObject({
      items: [{ id: first }],
      nextCursor: null,
    });
    expect(paid.body).toMatchObject({ items: [{ id: second }] });
    await list('?status=lost').expect(400);
    await list('', customer).expect(403);
  });

  it('shows an admin the customer, the driver and the last change of an order', async () => {
    const driverId = await addUser(db, {
      email: 'driver@example.com',
      role: 'driver',
    });
    const waiting = await addOrder(db, { customerId, restaurantId });
    const claimed = await addOrder(db, {
      customerId,
      restaurantId,
      driverId,
      status: 'ready',
    });
    const statusChangedAt = '2026-01-01T10:00:00.000Z';
    await db
      .update(orders)
      .set({ statusChangedAt: new Date(statusChangedAt) })
      .where(eq(orders.id, claimed));
    const get = (path: string, token: string) =>
      request(app.getHttpServer())
        .get(path)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

    const all = await get('/admin/orders', admin);
    expect(all.body).toMatchObject({
      items: [
        { id: claimed, customerId, driverId, statusChangedAt },
        { id: waiting, customerId, driverId: null },
      ],
    });

    // Not for the customer.
    const mine = await get(`/orders/${claimed}`, customer);
    expect(mine.body).not.toHaveProperty('driverId');
    expect(mine.body).not.toHaveProperty('customerId');
  });

  it('refuses an action from the wrong kind of user, whatever the route says', async () => {
    const id = await addOrder(db, { customerId, restaurantId });

    await expect(
      app
        .get(OrdersService)
        .perform('markPaid', id, { by: 'customer', userId: customerId }),
    ).rejects.toThrow('markPaid is for provider, not customer');

    expect((await orderRow(id)).status).toBe('pending_payment');
  });
});
