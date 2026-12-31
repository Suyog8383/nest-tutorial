import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { dishes, restaurants, users } from '../src/db/schema.js';
import { createTestApp, tokenFor } from './support/app.js';
import {
  addDish,
  addOwner,
  addRestaurant,
  addUser,
  openTestDb,
  resetDb,
} from './support/db.js';

describe('Owner restaurants', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let ownerId: number;
  let token: string;

  beforeAll(async () => {
    app = await createTestApp();
  });
  beforeEach(async () => {
    await resetDb(db);
    ownerId = await addOwner(db);
    token = await tokenFor(app, ownerId);
  });
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  type Method = 'get' | 'post' | 'patch' | 'delete';
  const send = (method: Method, path: string, body?: object, as = token) =>
    request(app.getHttpServer())
      [method](path)
      .set('Authorization', `Bearer ${as}`)
      .send(body);
  const addOtherOwner = () => addOwner(db, 'other@example.com');
  const newRestaurant = { name: 'Spice Route', city: 'Pune' };
  const newDish = { name: 'Dosa', pricePaise: 12000 };

  it('creates a pending restaurant that customers cannot see yet', async () => {
    const { body } = await send('post', '/restaurants', newRestaurant).expect(
      201,
    );

    expect(body).toEqual({ id: 1, ...newRestaurant, status: 'pending' });
    const [row] = await db.select().from(restaurants);
    expect(row.ownerId).toBe(ownerId);
    const list = await request(app.getHttpServer()).get('/restaurants');
    expect(list.body).toMatchObject({ items: [] });
  });

  it('lists only my restaurants, pending ones included', async () => {
    const approved = await addRestaurant(db, { ownerId });
    const pending = await addRestaurant(db, { ownerId, status: 'pending' });
    await addRestaurant(db, { ownerId: await addOtherOwner() });

    const { body } = await send('get', '/me/restaurants').expect(200);

    expect(body).toMatchObject({
      items: [
        { id: approved, status: 'approved' },
        { id: pending, status: 'pending' },
      ],
      nextCursor: null,
    });
    expect((body as { items: unknown[] }).items).toHaveLength(2);
  });

  it('pages through my restaurants', async () => {
    const first = await addRestaurant(db, { ownerId });
    const second = await addRestaurant(db, { ownerId });

    const one = await send('get', '/me/restaurants?limit=1').expect(200);
    const two = await send(
      'get',
      `/me/restaurants?limit=1&after=${first}`,
    ).expect(200);

    expect(one.body).toMatchObject({
      items: [{ id: first }],
      nextCursor: first,
    });
    expect(two.body).toMatchObject({
      items: [{ id: second }],
      nextCursor: null,
    });
  });

  it('shows me the menu of my pending restaurant', async () => {
    const id = await addRestaurant(db, { ownerId, status: 'pending' });
    const dishId = await addDish(db, { restaurantId: id });

    const { body } = await send('get', `/me/restaurants/${id}/menu`).expect(
      200,
    );

    expect(body).toMatchObject({
      restaurant: { id },
      dishes: [{ id: dishId }],
    });
  });

  it('changes only the fields that were sent', async () => {
    const id = await addRestaurant(db, { ownerId, name: 'Old', city: 'Pune' });

    const { body } = await send('patch', `/restaurants/${id}`, {
      name: 'New',
    }).expect(200);

    expect(body).toEqual({ id, name: 'New', city: 'Pune', status: 'approved' });
  });

  it('adds, changes and deletes a dish', async () => {
    const id = await addRestaurant(db, { ownerId });
    const menu = async () => {
      const { body } = await send('get', `/me/restaurants/${id}/menu`);
      return (body as { dishes: unknown[] }).dishes;
    };

    const created = await send(
      'post',
      `/restaurants/${id}/dishes`,
      newDish,
    ).expect(201);
    const dish = {
      id: 1,
      ...newDish,
      isAvailable: true,
      quantity: null,
      photoUrl: null,
    };
    expect(created.body).toEqual(dish);
    expect(await menu()).toEqual([dish]);

    const changed = await send('patch', `/restaurants/${id}/dishes/1`, {
      isAvailable: false,
    }).expect(200);
    expect(changed.body).toEqual({ ...dish, isAvailable: false });
    expect(await menu()).toEqual([{ ...dish, isAvailable: false }]);

    await send('delete', `/restaurants/${id}/dishes/1`).expect(204);
    expect(await menu()).toEqual([]);
  });

  it('limits a quantity, changes it, and removes the limit with null', async () => {
    const id = await addRestaurant(db, { ownerId });
    const { body } = await send('post', `/restaurants/${id}/dishes`, {
      ...newDish,
      quantity: 5,
    }).expect(201);
    expect(body).toMatchObject({ quantity: 5 });

    const { id: dishId } = body as { id: number };
    for (const quantity of [0, 10_000, null]) {
      const changed = await send(
        'patch',
        `/restaurants/${id}/dishes/${dishId}`,
        { quantity },
      ).expect(200);
      expect(changed.body).toMatchObject({ quantity });
    }
  });

  it('answers 409 for two dishes with one name', async () => {
    const id = await addRestaurant(db, { ownerId });
    await addDish(db, { restaurantId: id, name: 'Dosa' });
    const idli = await addDish(db, { restaurantId: id, name: 'Idli' });

    await send('post', `/restaurants/${id}/dishes`, newDish).expect(409);
    await send('patch', `/restaurants/${id}/dishes/${idli}`, {
      name: 'Dosa',
    }).expect(409);

    const rows = await db.select().from(dishes).orderBy(dishes.id);
    expect(rows.map((row) => row.name)).toEqual(['Dosa', 'Idli']);
  });

  /** Every owner endpoint, for one restaurant and dish. */
  const requests = (
    id: number,
    dishId: number,
  ): [Method, string, object | undefined][] => [
    ['get', `/me/restaurants/${id}/menu`, undefined],
    ['patch', `/restaurants/${id}`, { name: 'Changed' }],
    ['post', `/restaurants/${id}/dishes`, { name: 'Added', pricePaise: 100 }],
    ['patch', `/restaurants/${id}/dishes/${dishId}`, { pricePaise: 1 }],
    ['delete', `/restaurants/${id}/dishes/${dishId}`, undefined],
  ];
  const everything = async () => ({
    restaurants: await db.select().from(restaurants),
    dishes: await db.select().from(dishes),
  });

  it.each(['customer', 'driver', 'admin'] as const)(
    'answers 403 for role %s',
    async (role) => {
      const id = await addRestaurant(db, { ownerId });
      const dishId = await addDish(db, { restaurantId: id });
      const as = await tokenFor(app, await addUser(db, { role }));
      const before = await everything();

      await send('get', '/me/restaurants', undefined, as).expect(403);
      await send('post', '/restaurants', newRestaurant, as).expect(403);
      for (const [method, path, body] of requests(id, dishId)) {
        await send(method, path, body, as).expect(403);
      }

      expect(await everything()).toEqual(before);
    },
  );

  it('answers 401 without a token', async () => {
    const id = await addRestaurant(db, { ownerId });
    const dishId = await addDish(db, { restaurantId: id });
    const server = app.getHttpServer();

    await request(server).get('/me/restaurants').expect(401);
    await request(server).post('/restaurants').send(newRestaurant).expect(401);
    for (const [method, path, body] of requests(id, dishId)) {
      await request(server)[method](path).send(body).expect(401);
    }
  });

  it("answers the same 404 for another owner's restaurant and a missing one", async () => {
    const id = await addRestaurant(db, { ownerId: await addOtherOwner() });
    const dishId = await addDish(db, { restaurantId: id });
    const before = await everything();
    const missing = requests(999_999, 999_999);

    for (const [i, [method, path, body]] of requests(id, dishId).entries()) {
      const theirs = await send(method, path, body).expect(404);
      const none = await send(method, missing[i][1], body).expect(404);
      expect(theirs.body).toEqual(none.body);
    }

    expect(await everything()).toEqual(before);
  });

  it("answers 404 for another owner's dish under my restaurant", async () => {
    const mine = await addRestaurant(db, { ownerId });
    const theirs = await addRestaurant(db, { ownerId: await addOtherOwner() });
    const dishId = await addDish(db, { restaurantId: theirs });
    const before = await everything();
    const path = `/restaurants/${mine}/dishes/${dishId}`;

    await send('patch', path, { pricePaise: 1 }).expect(404);
    await send('delete', path).expect(404);

    expect(await everything()).toEqual(before);
  });

  it('applies a role change on the next request', async () => {
    await send('get', '/me/restaurants').expect(200);

    await db
      .update(users)
      .set({ role: 'customer' })
      .where(eq(users.id, ownerId));

    await send('get', '/me/restaurants').expect(403);
  });

  it.each([
    ['a status', { ...newRestaurant, status: 'approved' }],
    ['an ownerId', { ...newRestaurant, ownerId: 1 }],
    ['a null name', { ...newRestaurant, name: null }],
    ['an empty body', {}],
  ])('answers 400 for a restaurant with %s', async (_, body) => {
    const id = await addRestaurant(db, { ownerId, status: 'pending' });
    const before = await everything();

    await send('post', '/restaurants', body).expect(400);
    await send('patch', `/restaurants/${id}`, body).expect(400);

    expect(await everything()).toEqual(before);
  });

  it.each([
    ['price 0', { ...newDish, pricePaise: 0 }],
    ['price 1.5', { ...newDish, pricePaise: 1.5 }],
    ['price "100"', { ...newDish, pricePaise: '100' }],
    ['a price over the maximum', { ...newDish, pricePaise: 10_000_001 }],
    ['quantity -1', { ...newDish, quantity: -1 }],
    ['quantity 1.5', { ...newDish, quantity: 1.5 }],
    ['quantity 10001', { ...newDish, quantity: 10_001 }],
    ['quantity "5"', { ...newDish, quantity: '5' }],
    ['a null name', { ...newDish, name: null }],
    ['a restaurantId', { ...newDish, restaurantId: 1 }],
    ['an empty body', {}],
  ])('answers 400 for a dish with %s', async (_, body) => {
    const id = await addRestaurant(db, { ownerId });
    const dishId = await addDish(db, { restaurantId: id });
    const before = await everything();

    await send('post', `/restaurants/${id}/dishes`, body).expect(400);
    await send('patch', `/restaurants/${id}/dishes/${dishId}`, body).expect(
      400,
    );

    expect(await everything()).toEqual(before);
  });
});
