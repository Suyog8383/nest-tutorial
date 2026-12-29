import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp } from './support/app.js';
import { addOwner, addRestaurant, openTestDb, resetDb } from './support/db.js';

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
      for (let i = 0; i < 5; i++) {
        expected.push(await addRestaurant(db, { ownerId }));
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
      'city=a&city=b',
    ])('answers 400 for ?%s', async (query) => {
      await get(`/restaurants?${query}`).expect(400);
    });
  });
});
