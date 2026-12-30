import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { dishes, orderItems, orders } from '../src/db/schema.js';
import { createTestApp, listenLocally, tokenFor } from './support/app.js';
import {
  addDish,
  addOwner,
  addRestaurant,
  addUser,
  openTestDb,
  resetDb,
} from './support/db.js';

describe('Orders at the same moment', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let restaurantId: number;
  let ownerToken: string;
  let tokens: string[];

  beforeAll(async () => {
    app = await createTestApp();
    // One open port for all requests, so they really overlap.
    await listenLocally(app);
  });
  beforeEach(async () => {
    await resetDb(db);
    const ownerId = await addOwner(db);
    ownerToken = await tokenFor(app, ownerId);
    restaurantId = await addRestaurant(db, { ownerId });
    tokens = [];
    for (let i = 0; i < 10; i++) {
      const id = await addUser(db, { email: `customer${i}@example.com` });
      tokens.push(await tokenFor(app, id));
    }
  });
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const place = async (token: string, items: object[]) => {
    const { status } = await request(app.getHttpServer())
      .post('/orders')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ restaurantId, items, deliveryAddress: '1 Test Street' });
    return status;
  };
  const quantities = async () => {
    const rows = await db
      .select({ quantity: dishes.quantity })
      .from(dishes)
      .orderBy(asc(dishes.id));
    return rows.map((row) => row.quantity);
  };

  it('sells the last 3 pieces to exactly 3 of 10 customers', async () => {
    const dishId = await addDish(db, { restaurantId, quantity: 3 });

    const statuses = await Promise.all(
      tokens.map((token) => place(token, [{ dishId, quantity: 1 }])),
    );

    expect(statuses.toSorted((a, b) => a - b)).toEqual([
      ...Array<number>(3).fill(201),
      ...Array<number>(7).fill(409),
    ]);
    expect(await quantities()).toEqual([0]);
    expect(await db.$count(orders)).toBe(3);
  });

  it('finishes orders that list the same dishes in opposite order', async () => {
    const lines: object[] = [];
    for (let i = 0; i < 5; i++) {
      const dishId = await addDish(db, {
        restaurantId,
        name: `Dish ${i}`,
        quantity: 100,
      });
      lines.push({ dishId, quantity: 1 });
    }

    const statuses = await Promise.all(
      [...tokens, ...tokens].map((token, i) =>
        place(token, i % 2 ? lines : lines.toReversed()),
      ),
    );

    expect(statuses).toEqual(Array<number>(20).fill(201));
    expect(await quantities()).toEqual([80, 80, 80, 80, 80]);
  });

  it('finishes cancels and new orders for the same dishes', async () => {
    const lines: object[] = [];
    for (let i = 0; i < 5; i++) {
      const dishId = await addDish(db, {
        restaurantId,
        name: `Dish ${i}`,
        quantity: 100,
      });
      lines.push({ dishId, quantity: 1 });
    }
    // Saved in reverse, so returning them in saved order would be risky.
    for (const token of tokens) await place(token, lines.toReversed());

    const statuses = await Promise.all(
      tokens.flatMap((token, i) => [
        place(token, lines),
        request(app.getHttpServer())
          .post(`/orders/${i + 1}/cancel`)
          .set('Authorization', `Bearer ${token}`)
          .then(({ status }) => status),
      ]),
    );

    expect(statuses).toEqual(
      Array.from({ length: 20 }, (_, i) => (i % 2 ? 200 : 201)),
    );
    expect(await quantities()).toEqual([90, 90, 90, 90, 90]);
  });

  it('cancels orders while the owner renames dishes to taken names', async () => {
    const lines: { dishId: number; quantity: number }[] = [];
    for (let i = 0; i < 20; i++) {
      const dishId = await addDish(db, {
        restaurantId,
        name: `Dish ${i}`,
        quantity: 100,
      });
      lines.push({ dishId, quantity: 1 });
    }
    for (const token of tokens) await place(token, lines);
    const rename = async (dishId: number, name: string) => {
      const { status } = await request(app.getHttpServer())
        .patch(`/restaurants/${restaurantId}/dishes/${dishId}`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ name });
      return status;
    };
    const cancel = async (id: number, token: string) => {
      const { status } = await request(app.getHttpServer())
        .post(`/orders/${id}/cancel`)
        .set('Authorization', `Bearer ${token}`);
      return status;
    };

    // Later dishes take the names of earlier ones, which cancelling changes
    // first: each side could end up waiting for the other.
    const [cancels, renames] = await Promise.all([
      Promise.all(tokens.map((token, i) => cancel(i + 1, token))),
      Promise.all(
        lines
          .slice(10)
          .flatMap(({ dishId }, i) => [
            rename(dishId, `Dish ${i}`),
            rename(dishId, `Dish ${i + 1}`),
          ]),
      ),
    ]);

    expect(cancels).toEqual(Array<number>(10).fill(200));
    expect(renames).toEqual(Array<number>(20).fill(409));
    expect(await quantities()).toEqual(Array<number>(20).fill(100));
  }, 20_000);

  it('charges the total of the saved prices while the owner changes them', async () => {
    const dishId = await addDish(db, {
      restaurantId,
      pricePaise: 100,
      quantity: 100,
    });
    const reprice = (pricePaise: number) =>
      request(app.getHttpServer())
        .patch(`/restaurants/${restaurantId}/dishes/${dishId}`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ pricePaise })
        .expect(200);

    const [statuses] = await Promise.all([
      Promise.all(
        tokens.map((token) => place(token, [{ dishId, quantity: 2 }])),
      ),
      reprice(200),
    ]);

    expect(statuses).toEqual(Array<number>(10).fill(201));
    const rows = await db
      .select({ total: orders.totalPaise, price: orderItems.pricePaise })
      .from(orders)
      .innerJoin(orderItems, eq(orderItems.orderId, orders.id));
    expect(rows).toHaveLength(10);
    for (const { total, price } of rows) {
      expect([100, 200]).toContain(price);
      expect(total).toBe(price * 2);
    }
  });
});
