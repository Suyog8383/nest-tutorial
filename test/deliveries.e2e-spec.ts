import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { orders } from '../src/db/schema.js';
import { createTestApp, listenLocally, tokenFor } from './support/app.js';
import {
  addOrder,
  addOwner,
  addRestaurant,
  addUser,
  openTestDb,
  resetDb,
} from './support/db.js';

describe('Deliveries', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let customerId: number;
  let restaurantId: number;
  let driverId: number;
  let driver: string;

  beforeAll(async () => {
    app = await createTestApp();
    await listenLocally(app);
  });
  beforeEach(async () => {
    await resetDb(db);
    restaurantId = await addRestaurant(db, { ownerId: await addOwner(db) });
    customerId = await addUser(db);
    driverId = await addDriver('driver@example.com');
    driver = await tokenFor(app, driverId);
  });
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const addDriver = (email: string) => addUser(db, { email, role: 'driver' });
  const addReady = (values: { driverId?: number } = {}) =>
    addOrder(db, { customerId, restaurantId, status: 'ready', ...values });
  const get = (path: string, token = driver) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', `Bearer ${token}`);
  const act = (
    action: 'claim' | 'pick-up' | 'deliver',
    id: number,
    token = driver,
  ) =>
    request(app.getHttpServer())
      .post(`/deliveries/${id}/${action}`)
      .set('Authorization', `Bearer ${token}`);
  const orderRow = async (id: number) => {
    const [row] = await db.select().from(orders).where(eq(orders.id, id));
    return row;
  };

  it('lists ready orders without a driver, longest waiting first, without the address', async () => {
    const newer = await addReady();
    const older = await addReady();
    const readySince = new Date('2026-01-01T10:00:00.000Z');
    await db
      .update(orders)
      .set({ statusChangedAt: readySince })
      .where(eq(orders.id, older));
    await addReady({ driverId: await addDriver('other@example.com') });
    await addOrder(db, { customerId, restaurantId, status: 'accepted' });

    const { body } = await get('/deliveries/available').expect(200);

    expect(body).toEqual({
      items: [
        {
          id: older,
          restaurant: { id: restaurantId, name: 'Test Kitchen', city: 'Pune' },
          readySince: readySince.toISOString(),
        },
        expect.objectContaining({ id: newer }),
      ],
    });
    const short = await get('/deliveries/available?limit=1').expect(200);
    expect((short.body as { items: object[] }).items).toHaveLength(1);
  });

  it('shows a new order in one city behind 50 old ones in another', async () => {
    const mumbai = await addRestaurant(db, {
      ownerId: await addOwner(db, 'mumbai@example.com'),
      city: 'Mumbai',
    });
    for (let i = 0; i < 50; i++) {
      await addOrder(db, { customerId, restaurantId: mumbai, status: 'ready' });
    }
    const id = await addReady();

    const { body } = await get('/deliveries/available?city=pune').expect(200);

    const { items } = body as { items: { id: number }[] };
    expect(items.map((item) => item.id)).toEqual([id]);
    await get('/deliveries/available?city=').expect(400);
  });

  it('claims, picks up and delivers an order', async () => {
    const id = await addReady();

    const claimed = await act('claim', id).expect(200);
    const pickedUp = await act('pick-up', id).expect(200);
    const delivered = await act('deliver', id).expect(200);

    expect(claimed.body).toMatchObject({
      id,
      status: 'ready',
      deliveryAddress: '1 Test Street',
    });
    expect(pickedUp.body).toMatchObject({ id, status: 'picked_up' });
    expect(delivered.body).toMatchObject({ id, status: 'delivered' });
    expect(await orderRow(id)).toMatchObject({ driverId, status: 'delivered' });
  });

  it('shows the driver the city of a claimed order', async () => {
    const id = await addReady();

    const { body } = await act('claim', id).expect(200);

    expect(body).toMatchObject({
      restaurant: { id: restaurantId, name: 'Test Kitchen', city: 'Pune' },
    });
  });

  it('gives one order to exactly one of 10 drivers at once', async () => {
    const id = await addReady();
    const drivers: { id: number; token: string }[] = [];
    for (let i = 0; i < 10; i++) {
      const userId = await addDriver(`driver${i}@example.com`);
      drivers.push({ id: userId, token: await tokenFor(app, userId) });
    }

    const answers = await Promise.all(
      drivers.map(async ({ token }) => act('claim', id, token)),
    );

    const statuses = answers.map((answer) => answer.status);
    expect(statuses.toSorted((a, b) => a - b)).toEqual([
      200,
      ...Array<number>(9).fill(409),
    ]);
    const winner = drivers[statuses.indexOf(200)];
    expect((await orderRow(id)).driverId).toBe(winner.id);
  });

  it('lets a driver hold one active order', async () => {
    for (let round = 0; round < 10; round++) {
      await db.delete(orders);
      const ids = [await addReady(), await addReady()];

      const answers = await Promise.all(
        ids.map(async (id) => act('claim', id)),
      );

      const statuses = answers.map((answer) => answer.status);
      expect(statuses.toSorted((a, b) => a - b)).toEqual([200, 409]);
      expect(answers[statuses.indexOf(409)].body).toMatchObject({
        message: 'Finish your current delivery first',
      });
      expect(await db.$count(orders, eq(orders.driverId, driverId))).toBe(1);
    }
  });

  it('lets a driver claim again after delivering', async () => {
    const first = await addReady();
    const second = await addReady();
    await act('claim', first).expect(200);
    await act('pick-up', first).expect(200);
    await act('claim', second).expect(409);
    await act('deliver', first).expect(200);

    await act('claim', second).expect(200);
  });

  it('gives the same 409 for an order that is taken, not ready or missing', async () => {
    const taken = await addReady({
      driverId: await addDriver('other@example.com'),
    });
    const notReady = await addOrder(db, {
      customerId,
      restaurantId,
      status: 'accepted',
    });

    for (const id of [taken, notReady, 999]) {
      const { body } = await act('claim', id).expect(409);
      expect(body).toMatchObject({ message: 'This order is not available' });
    }
    expect((await orderRow(taken)).driverId).not.toBe(driverId);
    expect((await orderRow(notReady)).driverId).toBeNull();
  });

  it("answers 404 for another driver's order and an unclaimed one", async () => {
    const theirs = await addReady({
      driverId: await addDriver('other@example.com'),
    });
    const unclaimed = await addReady();

    for (const id of [theirs, unclaimed]) {
      const { body } = await act('pick-up', id).expect(404);
      expect(body).toMatchObject({ message: 'Order not found' });
      expect((await orderRow(id)).status).toBe('ready');
    }
  });

  it('answers 409 when delivering before picking up', async () => {
    const id = await addReady({ driverId });

    await act('deliver', id).expect(409);

    expect((await orderRow(id)).status).toBe('ready');
  });

  it('lists only my deliveries, newest first, page by page', async () => {
    const mine = { customerId, restaurantId, driverId };
    const first = await addOrder(db, { ...mine, status: 'delivered' });
    const second = await addOrder(db, { ...mine, status: 'picked_up' });
    await addReady({ driverId: await addDriver('other@example.com') });

    const page1 = await get('/me/deliveries?limit=1').expect(200);
    const page2 = await get(`/me/deliveries?after=${second}`).expect(200);

    expect(page1.body).toMatchObject({
      items: [{ id: second, deliveryAddress: '1 Test Street' }],
      nextCursor: second,
    });
    expect(page2.body).toMatchObject({
      items: [{ id: first }],
      nextCursor: null,
    });
  });

  it.each(['customer', 'restaurant_owner', 'admin'] as const)(
    'answers 403 for role %s',
    async (role) => {
      const id = await addReady();
      const userId = await addUser(db, { email: 'other@example.com', role });
      const token = await tokenFor(app, userId);

      await get('/deliveries/available', token).expect(403);
      await get('/me/deliveries', token).expect(403);
      for (const action of ['claim', 'pick-up', 'deliver'] as const) {
        await act(action, id, token).expect(403);
      }

      expect((await orderRow(id)).driverId).toBeNull();
    },
  );
});
