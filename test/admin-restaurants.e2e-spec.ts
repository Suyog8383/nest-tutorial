import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { restaurants } from '../src/db/schema.js';
import { createTestApp, tokenFor } from './support/app.js';
import {
  addOwner,
  addRestaurant,
  addUser,
  openTestDb,
  resetDb,
} from './support/db.js';

describe('Admin restaurants', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let ownerId: number;
  let adminToken: string;

  beforeAll(async () => {
    app = await createTestApp();
  });
  beforeEach(async () => {
    await resetDb(db);
    ownerId = await addOwner(db);
    const adminId = await addUser(db, {
      email: 'admin@example.com',
      role: 'admin',
    });
    adminToken = await tokenFor(app, adminId);
  });
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const send = (method: 'get' | 'post', path: string, as = adminToken) =>
    request(app.getHttpServer())
      [method](path)
      .set('Authorization', `Bearer ${as}`);
  const list = (query = '') => send('get', `/admin/restaurants${query}`);
  const approve = (id: number) =>
    send('post', `/admin/restaurants/${id}/approve`);

  it('goes from sign-up to a public restaurant', async () => {
    const server = app.getHttpServer();
    const account = {
      email: 'new-owner@example.com',
      password: 'example password',
    };
    await request(server)
      .post('/auth/sign-up')
      .send({ ...account, name: 'New Owner', role: 'restaurant_owner' })
      .expect(201);
    const login = await request(server)
      .post('/auth/token')
      .send(account)
      .expect(200);
    const { accessToken } = login.body as { accessToken: string };

    const created = await send('post', '/restaurants', accessToken)
      .send({ name: 'Spice Route', city: 'Pune' })
      .expect(201);
    const { id } = created.body as { id: number };
    await request(server).get(`/restaurants/${id}/menu`).expect(404);

    const approved = await approve(id).expect(200);

    const restaurant = { id, name: 'Spice Route', city: 'Pune' };
    expect(approved.body).toEqual({ ...restaurant, status: 'approved' });
    const { body } = await request(server).get('/restaurants').expect(200);
    expect(body).toMatchObject({ items: [restaurant] });
  });

  it('lists pending restaurants page by page', async () => {
    const first = await addRestaurant(db, { ownerId, status: 'pending' });
    await addRestaurant(db, { ownerId, status: 'approved' });
    const second = await addRestaurant(db, { ownerId, status: 'pending' });

    const one = await list('?limit=1').expect(200);
    const two = await list(`?limit=1&after=${first}`).expect(200);

    expect(one.body).toEqual({
      items: [
        { id: first, name: 'Test Kitchen', city: 'Pune', status: 'pending' },
      ],
      nextCursor: first,
    });
    expect(two.body).toMatchObject({
      items: [{ id: second }],
      nextCursor: null,
    });
  });

  it('lists approved restaurants when asked', async () => {
    await addRestaurant(db, { ownerId, status: 'pending' });
    const id = await addRestaurant(db, { ownerId, status: 'approved' });

    const { body } = await list('?status=approved').expect(200);

    expect(body).toMatchObject({ items: [{ id }] });
    expect((body as { items: unknown[] }).items).toHaveLength(1);
  });

  it('answers 400 for an unknown status', async () => {
    await list('?status=closed').expect(400);
  });

  it('answers 200 when approving twice', async () => {
    const id = await addRestaurant(db, { ownerId, status: 'pending' });

    const first = await approve(id).expect(200);
    const second = await approve(id).expect(200);

    expect(second.body).toEqual(first.body);
  });

  it('approves only the restaurant that was asked for', async () => {
    const id = await addRestaurant(db, { ownerId, status: 'pending' });
    const other = await addRestaurant(db, { ownerId, status: 'pending' });

    await approve(id).expect(200);

    const { body } = await list().expect(200);
    expect(body).toMatchObject({ items: [{ id: other }] });
  });

  it('answers 404 for a missing restaurant', async () => {
    const { body } = await approve(999_999).expect(404);

    expect(body).toMatchObject({ message: 'Restaurant not found' });
  });

  it.each(['customer', 'driver', 'restaurant_owner'] as const)(
    'answers 403 for role %s',
    async (role) => {
      const userId = await addUser(db, { role });
      const as = await tokenFor(app, userId);
      const id = await addRestaurant(db, {
        ownerId: userId,
        status: 'pending',
      });

      await send('get', '/admin/restaurants', as).expect(403);
      await send('post', `/admin/restaurants/${id}/approve`, as).expect(403);

      const [row] = await db.select().from(restaurants);
      expect(row.status).toBe('pending');
    },
  );
});
