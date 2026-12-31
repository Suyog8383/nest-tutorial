import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp } from './support/app.js';
import {
  addDish,
  addOwner,
  addRestaurant,
  openTestDb,
  resetDb,
} from './support/db.js';

describe('Restaurants', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let ownerId: number;

  beforeAll(async () => {
    app = await createTestApp();
  });
  beforeEach(async () => {
    await resetDb(db);
    ownerId = await addOwner(db);
  });
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const get = (path: string) => request(app.getHttpServer()).get(path);

  describe('GET /restaurants', () => {
    it('returns only approved restaurants, without ownerId or status', async () => {
      const id = await addRestaurant(db, { ownerId, name: 'Open Kitchen' });
      await addRestaurant(db, { ownerId, status: 'pending' });

      const { body } = await get('/restaurants').expect(200);

      expect(body).toEqual({
        items: [{ id, name: 'Open Kitchen', city: 'Pune' }],
        nextCursor: null,
      });
    });

    it('pages through 5 restaurants with limit=2 without gaps or repeats', async () => {
      const expected: number[] = [];
      // Cities in reverse order: the city index returns ids backwards, so only
      // an explicit ORDER BY id gives the right pages.
      for (const city of ['Thane', 'Surat', 'Pune', 'Nashik', 'Mumbai']) {
        expected.push(await addRestaurant(db, { ownerId, city }));
      }

      const sizes: number[] = [];
      const seen: number[] = [];
      let after = '';
      do {
        const { body } = await get(`/restaurants?limit=2${after}`).expect(200);
        const page = body as {
          items: { id: number }[];
          nextCursor: number | null;
        };
        sizes.push(page.items.length);
        seen.push(...page.items.map((item) => item.id));
        after = page.nextCursor === null ? '' : `&after=${page.nextCursor}`;
      } while (after && sizes.length < 10);

      expect(sizes).toEqual([2, 2, 1]);
      expect(seen).toEqual(expected);
    });

    it('has no next page when the last page is exactly full', async () => {
      await addRestaurant(db, { ownerId });
      await addRestaurant(db, { ownerId });

      const { body } = await get('/restaurants?limit=2').expect(200);

      expect(body).toMatchObject({ nextCursor: null });
      expect((body as { items: unknown[] }).items).toHaveLength(2);
    });

    it.each(['Pune', 'pune', '%20PUNE%20'])(
      'filters by city %s',
      async (city) => {
        const id = await addRestaurant(db, { ownerId, city: 'Pune' });
        await addRestaurant(db, { ownerId, city: 'Mumbai' });

        const { body } = await get(`/restaurants?city=${city}`).expect(200);

        expect(body).toMatchObject({ items: [{ id, city: 'Pune' }] });
      },
    );

    it('returns an empty page for an unknown city', async () => {
      await addRestaurant(db, { ownerId });

      const { body } = await get('/restaurants?city=Atlantis').expect(200);

      expect(body).toEqual({ items: [], nextCursor: null });
    });

    it.each([
      'limit=0',
      'limit=51',
      'limit=abc',
      'after=abc',
      'after=0',
      'city=',
      'city=%00',
      'city=a&city=b',
    ])('answers 400 for ?%s', async (query) => {
      await get(`/restaurants?${query}`).expect(400);
    });
  });

  describe('GET /restaurants/:id/menu', () => {
    it('returns the restaurant and its dishes with quantities, ordered by name', async () => {
      const id = await addRestaurant(db, { ownerId, name: 'Open Kitchen' });
      const thali = await addDish(db, {
        restaurantId: id,
        name: 'Thali',
        pricePaise: 18000,
        isAvailable: false,
      });
      const biryani = await addDish(db, {
        restaurantId: id,
        name: 'Biryani',
        pricePaise: 24900,
        quantity: 5,
      });

      const { body } = await get(`/restaurants/${id}/menu`).expect(200);

      expect(body).toEqual({
        restaurant: { id, name: 'Open Kitchen', city: 'Pune' },
        dishes: [
          {
            id: biryani,
            name: 'Biryani',
            pricePaise: 24900,
            isAvailable: true,
            quantity: 5,
            photoUrl: null,
          },
          {
            id: thali,
            name: 'Thali',
            pricePaise: 18000,
            isAvailable: false,
            quantity: null,
            photoUrl: null,
          },
        ],
      });
    });

    it('orders dishes without regard to capitals', async () => {
      const id = await addRestaurant(db, { ownerId });
      await addDish(db, { restaurantId: id, name: 'Zebra Cake' });
      await addDish(db, { restaurantId: id, name: 'apple pie' });

      const { body } = await get(`/restaurants/${id}/menu`).expect(200);

      const { dishes } = body as { dishes: { name: string }[] };
      expect(dishes.map((d) => d.name)).toEqual(['apple pie', 'Zebra Cake']);
    });

    it('does not include dishes of another restaurant', async () => {
      const id = await addRestaurant(db, { ownerId });
      const otherId = await addRestaurant(db, { ownerId });
      const dishId = await addDish(db, { restaurantId: id });
      await addDish(db, { restaurantId: otherId, name: 'Dosa' });

      const { body } = await get(`/restaurants/${id}/menu`).expect(200);

      const { dishes } = body as { dishes: { id: number }[] };
      expect(dishes.map((dish) => dish.id)).toEqual([dishId]);
    });

    it('returns an empty list for a restaurant without dishes', async () => {
      const id = await addRestaurant(db, { ownerId });

      const { body } = await get(`/restaurants/${id}/menu`).expect(200);

      expect(body).toMatchObject({ restaurant: { id }, dishes: [] });
    });

    it('answers the same 404 for a pending and a missing restaurant', async () => {
      const id = await addRestaurant(db, { ownerId, status: 'pending' });
      await addDish(db, { restaurantId: id });

      const pending = await get(`/restaurants/${id}/menu`).expect(404);
      const missing = await get('/restaurants/999999/menu').expect(404);

      expect(pending.body).toMatchObject({ message: 'Restaurant not found' });
      expect(pending.body).toEqual(missing.body);
    });

    it.each(['abc', '0', '-1', '1.5', '99999999999'])(
      'answers 400 for id %s',
      async (id) => {
        await get(`/restaurants/${id}/menu`).expect(400);
      },
    );
  });
});
