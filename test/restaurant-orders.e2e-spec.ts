import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { dishes, orders } from '../src/db/schema.js';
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

describe('Restaurant orders', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let customerId: number;
  let ownerId: number;
  let restaurantId: number;
  let owner: string;

  beforeAll(async () => {
    app = await createTestApp();
    await listenLocally(app);
  });
  beforeEach(async () => {
    await resetDb(db);
    ownerId = await addOwner(db);
    owner = await tokenFor(app, ownerId);
    restaurantId = await addRestaurant(db, { ownerId });
    customerId = await addUser(db);
  });
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const list = (query = '', id = restaurantId, token = owner) =>
    request(app.getHttpServer())
      .get(`/restaurants/${id}/orders${query}`)
      .set('Authorization', `Bearer ${token}`);
  const act = (
    action: 'accept' | 'reject' | 'ready',
    orderId: number,
    id = restaurantId,
    token = owner,
  ) =>
    request(app.getHttpServer())
      .post(`/restaurants/${id}/orders/${orderId}/${action}`)
      .set('Authorization', `Bearer ${token}`);
  const statusOf = async (id: number) => {
    const [row] = await db.select().from(orders).where(eq(orders.id, id));
    return row.status;
  };
  const quantityOf = async (id: number) => {
    const [row] = await db.select().from(dishes).where(eq(dishes.id, id));
    return row.quantity;
  };

  it('lists the paid orders of my restaurant, oldest first, without the address', async () => {
    const mine = { customerId, restaurantId, status: 'paid' as const };
    const first = await addOrder(db, { ...mine, items: [{ name: 'One' }] });
    const second = await addOrder(db, mine);
    const third = await addOrder(db, mine);
    await addOrder(db, { customerId, restaurantId });
    await addOrder(db, { ...mine, status: 'accepted' });
    const otherRestaurant = await addRestaurant(db, { ownerId });
    await addOrder(db, { ...mine, restaurantId: otherRestaurant });

    const page1 = await list('?limit=2').expect(200);
    const page2 = await list(`?limit=2&after=${second}`).expect(200);

    expect(page1.body).toEqual({
      items: [
        {
          id: first,
          restaurant: { id: restaurantId, name: 'Test Kitchen', city: 'Pune' },
          status: 'paid',
          items: [
            { dishId: null, name: 'One', pricePaise: 24900, quantity: 1 },
          ],
          totalPaise: 24900,
          createdAt: expect.any(String) as string,
        },
        expect.objectContaining({ id: second }),
      ],
      nextCursor: second,
    });
    expect(page2.body).toMatchObject({
      items: [{ id: third }],
      nextCursor: null,
    });
  });

  it('lists orders with another status', async () => {
    await addOrder(db, { customerId, restaurantId, status: 'paid' });
    const accepted = await addOrder(db, {
      customerId,
      restaurantId,
      status: 'accepted',
    });

    const { body } = await list('?status=accepted').expect(200);

    expect(body).toMatchObject({ items: [{ id: accepted }] });
  });

  it('accepts an order and marks it ready, without showing the address', async () => {
    const id = await addOrder(db, { customerId, restaurantId, status: 'paid' });

    const accepted = await act('accept', id).expect(200);
    const ready = await act('ready', id).expect(200);

    expect(accepted.body).toMatchObject({ id, status: 'accepted' });
    expect(ready.body).toMatchObject({ id, status: 'ready' });
    expect(accepted.body).not.toHaveProperty('deliveryAddress');
    expect(ready.body).not.toHaveProperty('deliveryAddress');
    expect(await statusOf(id)).toBe('ready');
  });

  it('rejects an order and returns the stock', async () => {
    const dishId = await addDish(db, { restaurantId, quantity: 3 });
    const id = await addOrder(db, {
      customerId,
      restaurantId,
      status: 'paid',
      items: [{ dishId, quantity: 2, tookStock: true }],
    });

    const { body } = await act('reject', id).expect(200);

    expect(body).toMatchObject({ id, status: 'rejected' });
    expect(await quantityOf(dishId)).toBe(5);
  });

  it('answers 409 for a change the rules do not allow', async () => {
    const id = await addOrder(db, { customerId, restaurantId, status: 'paid' });

    await act('ready', id).expect(409);
    await act('accept', id).expect(200);
    await act('accept', id).expect(409);
    await act('reject', id).expect(409);

    expect(await statusOf(id)).toBe('accepted');
  });

  it('lets only one of cancel and accept win', async () => {
    const dishId = await addDish(db, { restaurantId, quantity: 0 });
    const customer = await tokenFor(app, customerId);
    for (let round = 0; round < 20; round++) {
      await db.update(dishes).set({ quantity: 0 });
      const id = await addOrder(db, {
        customerId,
        restaurantId,
        status: 'paid',
        items: [{ dishId, tookStock: true }],
      });
      const cancel = async () =>
        request(app.getHttpServer())
          .post(`/orders/${id}/cancel`)
          .set('Authorization', `Bearer ${customer}`);
      const accept = async () => act('accept', id);

      // Take turns starting, so both sides get a chance to win.
      const [cancelled, accepted] =
        round % 2
          ? await Promise.all([cancel(), accept()])
          : (await Promise.all([accept(), cancel()])).toReversed();

      const cancelWon = cancelled.status === 200;
      expect([cancelled.status, accepted.status]).toEqual(
        cancelWon ? [200, 409] : [409, 200],
      );
      expect(await statusOf(id)).toBe(cancelWon ? 'cancelled' : 'accepted');
      expect(await quantityOf(dishId)).toBe(cancelWon ? 1 : 0);
    }
  });

  it("answers 404 for another owner's restaurant", async () => {
    const otherId = await addOwner(db, 'other@example.com');
    const theirs = await addRestaurant(db, { ownerId: otherId });
    const id = await addOrder(db, {
      customerId,
      restaurantId: theirs,
      status: 'paid',
    });

    const a = await list('', theirs).expect(404);
    const b = await list('', 999).expect(404);
    expect(a.body).toEqual(b.body);
    expect(a.body).toMatchObject({ message: 'Restaurant not found' });
    for (const action of ['accept', 'reject', 'ready'] as const) {
      const { body } = await act(action, id, theirs).expect(404);
      expect(body).toMatchObject({ message: 'Order not found' });
    }

    expect(await statusOf(id)).toBe('paid');
  });

  it("answers 404 for another restaurant's order under mine", async () => {
    const otherId = await addOwner(db, 'other@example.com');
    const theirs = await addRestaurant(db, { ownerId: otherId });
    const id = await addOrder(db, {
      customerId,
      restaurantId: theirs,
      status: 'paid',
    });

    const { body } = await act('accept', id).expect(404);

    expect(body).toMatchObject({ message: 'Order not found' });
    expect(await statusOf(id)).toBe('paid');
  });

  it('answers 400 when listing pending_payment orders', () =>
    list('?status=pending_payment').expect(400));

  it.each(['customer', 'driver', 'admin'] as const)(
    'answers 403 for role %s',
    async (role) => {
      const id = await addOrder(db, {
        customerId,
        restaurantId,
        status: 'paid',
      });
      const userId = await addUser(db, { email: 'other@example.com', role });
      const token = await tokenFor(app, userId);

      await list('', restaurantId, token).expect(403);
      for (const action of ['accept', 'reject', 'ready'] as const) {
        await act(action, id, restaurantId, token).expect(403);
      }

      expect(await statusOf(id)).toBe('paid');
    },
  );
});
