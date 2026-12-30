import { randomUUID } from 'node:crypto';
import { connect, createServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { dishes, orders, restaurants } from '../src/db/schema.js';
import { MenuCache } from '../src/restaurants/menu-cache.js';
import { createTestApp, tokenFor } from './support/app.js';
import {
  addDish,
  addOwner,
  addRestaurant,
  addUser,
  openTestDb,
  resetDb,
} from './support/db.js';
import { openTestRedis } from './support/redis.js';

type MenuBody = {
  restaurant: { name: string };
  dishes: { name: string; pricePaise: number; quantity: number | null }[];
};

describe('Menu cache', () => {
  const db = openTestDb();
  let redis: Awaited<ReturnType<typeof openTestRedis>>;
  let app: INestApplication<App>;
  let ownerId: number;
  let restaurantId: number;
  let dishId: number;

  beforeAll(async () => {
    redis = await openTestRedis();
    app = await createTestApp();
  });
  beforeEach(async () => {
    await resetDb(db);
    ownerId = await addOwner(db);
    restaurantId = await addRestaurant(db, { ownerId });
    dishId = await addDish(db, { restaurantId, pricePaise: 24900 });
  });
  afterAll(async () => {
    await app.close();
    await redis.close();
    await db.$client.end();
  });

  const menu = (id = restaurantId, from = app) =>
    request(from.getHttpServer()).get(`/restaurants/${id}/menu`);
  const price = async () => {
    const { body } = await menu().expect(200);
    return (body as MenuBody).dishes[0].pricePaise;
  };
  /** Changes the price behind the app's back, so the cache doesn't know. */
  const setPriceInDb = (pricePaise: number) =>
    db.update(dishes).set({ pricePaise }).where(eq(dishes.id, dishId));

  /** The real app, with another address for Redis. */
  const appWithRedis = async (url: string) => {
    const get = Reflect.get(ConfigService.prototype, 'get') as (
      ...args: unknown[]
    ) => unknown;
    const spy = vi
      .spyOn(ConfigService.prototype, 'get')
      .mockImplementation(function (this: ConfigService, ...args: unknown[]) {
        return args[0] === 'REDIS_URL' ? url : get.apply(this, args);
      });
    try {
      return await createTestApp();
    } finally {
      spy.mockRestore();
    }
  };

  it('reads the menu from the database once, and then from the cache', async () => {
    const first = await menu().expect(200);
    await setPriceInDb(100);

    const second = await menu().expect(200);

    expect(second.body).toEqual(first.body);
  });

  it('reads it again after 60 seconds', async () => {
    await menu().expect(200);

    const keys = await redis.keys('*');
    expect(keys).toHaveLength(1);
    const lifetime = await redis.pTTL(keys[0]);
    expect(lifetime).toBeGreaterThan(55_000);
    expect(lifetime).toBeLessThanOrEqual(60_000);

    await setPriceInDb(100);
    await redis.pExpire(keys[0], 1);
    await vi.waitFor(async () => expect(await price()).toBe(100));
  });

  it("doesn't remember a missing or pending restaurant", async () => {
    const pending = await addRestaurant(db, { ownerId, status: 'pending' });
    await menu(pending).expect(404);
    await menu(999).expect(404);
    expect(await redis.dbSize()).toBe(0);

    await db.update(restaurants).set({ status: 'approved' });

    await menu(pending).expect(200);
  });

  it("doesn't use the cache for the owner's own menu", async () => {
    await menu().expect(200);
    await setPriceInDb(100);

    const { body } = await request(app.getHttpServer())
      .get(`/me/restaurants/${restaurantId}/menu`)
      .set('Authorization', `Bearer ${await tokenFor(app, ownerId)}`)
      .expect(200);

    expect((body as MenuBody).dishes[0].pricePaise).toBe(100);
  });

  describe('when the menu changes', () => {
    let owner: string;
    let customer: string;

    beforeEach(async () => {
      owner = await tokenFor(app, ownerId);
      customer = await tokenFor(app, await addUser(db));
    });

    const send = (
      method: 'post' | 'patch' | 'delete',
      path: string,
      body?: object,
    ) =>
      request(app.getHttpServer())
        [method](`/restaurants/${restaurantId}${path}`)
        .set('Authorization', `Bearer ${owner}`)
        .send(body);
    const readMenu = async () => {
      const { body } = await menu().expect(200);
      return body as MenuBody;
    };
    const names = async () => (await readMenu()).dishes.map((d) => d.name);
    const left = async () => (await readMenu()).dishes[0].quantity;
    const place = (quantity: number, to = app) =>
      request(to.getHttpServer())
        .post('/orders')
        .set('Authorization', `Bearer ${customer}`)
        .set('Idempotency-Key', randomUUID())
        .send({
          restaurantId,
          items: [{ dishId, quantity }],
          deliveryAddress: '1 Test Street',
        });
    const cancel = (id: number) =>
      request(app.getHttpServer())
        .post(`/orders/${id}/cancel`)
        .set('Authorization', `Bearer ${customer}`);

    it('shows a new price at once, and a new or deleted dish', async () => {
      await readMenu();

      await send('patch', `/dishes/${dishId}`, { pricePaise: 100 }).expect(200);
      expect(await price()).toBe(100);

      const naan = { name: 'Naan', pricePaise: 4500 };
      await send('post', '/dishes', naan).expect(201);
      expect(await names()).toEqual(['Biryani', 'Naan']);

      await send('delete', `/dishes/${dishId}`).expect(204);
      expect(await names()).toEqual(['Naan']);
    });

    it('shows the new name of a restaurant at once', async () => {
      await readMenu();

      await send('patch', '', { name: 'New Name' }).expect(200);

      expect((await readMenu()).restaurant.name).toBe('New Name');
    });

    it('shows how many are left after an order, and after a cancel', async () => {
      await db.update(dishes).set({ quantity: 5 });
      expect(await left()).toBe(5);

      const { body } = await place(2).expect(201);
      expect(await left()).toBe(3);

      await cancel((body as { id: number }).id).expect(200);
      expect(await left()).toBe(5);
    });

    it('forgets only after the commit, when others can read the new number', async () => {
      await db.update(dishes).set({ quantity: 5 });
      const seen: (number | null)[] = [];
      // Reads on its own connection, like another request would.
      const spy = vi
        .spyOn(app.get(MenuCache), 'forget')
        .mockImplementation(async () => {
          const [dish] = await db.select().from(dishes);
          seen.push(dish.quantity);
        });
      try {
        const { body } = await place(2).expect(201);
        await cancel((body as { id: number }).id).expect(200);
      } finally {
        spy.mockRestore();
      }

      expect(seen).toEqual([3, 5]);
    });

    it('keeps the entry when an order changes nothing on the menu', async () => {
      await readMenu();
      // A dish without a limit: the menu says the same before and after.
      const { body } = await place(2).expect(201);
      await cancel((body as { id: number }).id).expect(200);
      // Not allowed, so nothing changes.
      await cancel((body as { id: number }).id).expect(409);

      expect(await redis.exists(`menu:${restaurantId}`)).toBe(1);
    });

    it('keeps the entry when the order fails', async () => {
      await db.update(dishes).set({ quantity: 1 });
      await readMenu();

      await place(2).expect(409);

      expect(await redis.exists(`menu:${restaurantId}`)).toBe(1);
    });

    it('forgets only the menu of that restaurant', async () => {
      const other = await addRestaurant(db, { ownerId, name: 'Other' });
      await menu(other).expect(200);
      await readMenu();

      await send('patch', `/dishes/${dishId}`, { pricePaise: 100 }).expect(200);

      expect(await redis.keys('*')).toEqual([`menu:${other}`]);
    });

    it('takes the new price for an order while the cache still has the old one', async () => {
      await readMenu();
      await setPriceInDb(100);
      expect(await price()).toBe(24900);

      const { body } = await place(1).expect(201);

      expect(body).toMatchObject({ totalPaise: 100 });
    });

    it('places an order while Redis is down', async () => {
      await db.update(dishes).set({ quantity: 5 });
      const broken = await appWithRedis('redis://127.0.0.1:1');
      try {
        const start = Date.now();
        await place(1, broken).expect(201);
        expect(Date.now() - start).toBeLessThan(1000);
      } finally {
        await broken.close();
      }
      expect(await db.$count(orders)).toBe(1);
    });
  });

  describe('when Redis has a problem', () => {
    const answersFromDatabase = async (from: INestApplication<App>) => {
      for (const pricePaise of [100, 200]) {
        await setPriceInDb(pricePaise);
        const start = Date.now();
        const { body } = await menu(restaurantId, from).expect(200);
        expect(Date.now() - start).toBeLessThan(1000);
        expect((body as MenuBody).dishes[0].pricePaise).toBe(pricePaise);
      }
    };

    it('answers from the database when Redis is down', async () => {
      // Nothing listens on port 1.
      const broken = await appWithRedis('redis://127.0.0.1:1');
      try {
        await answersFromDatabase(broken);
      } finally {
        await broken.close();
      }
    });

    it('answers from the database when Redis accepts the connection but never answers', async () => {
      const sockets: Socket[] = [];
      const silent = createServer((socket) => sockets.push(socket));
      await new Promise<void>((resolve) =>
        silent.listen(0, '127.0.0.1', resolve),
      );
      const { port } = silent.address() as AddressInfo;
      const broken = await appWithRedis(`redis://127.0.0.1:${port}`);
      try {
        await answersFromDatabase(broken);
        expect(sockets.length).toBeGreaterThan(0);
      } finally {
        await broken.close();
        for (const socket of sockets) socket.destroy();
        silent.close();
      }
    });

    it('uses the cache again when Redis is back', async () => {
      const probe = createServer();
      await new Promise<void>((resolve) =>
        probe.listen(0, '127.0.0.1', resolve),
      );
      const { port } = probe.address() as AddressInfo;
      await new Promise((resolve) => probe.close(resolve));
      const recovering = await appWithRedis(`redis://127.0.0.1:${port}/1`);
      const sockets: Socket[] = [];
      // Forwards to the real Redis, once it is "started".
      const proxy = createServer((socket) => {
        const real = connect(6380, '127.0.0.1');
        sockets.push(socket, real);
        socket.pipe(real).pipe(socket);
        socket.on('error', () => real.destroy());
        real.on('error', () => socket.destroy());
      });
      try {
        await menu(restaurantId, recovering).expect(200);
        expect(await redis.dbSize()).toBe(0);

        await new Promise<void>((resolve) =>
          proxy.listen(port, '127.0.0.1', resolve),
        );

        await vi.waitFor(
          async () => {
            await menu(restaurantId, recovering).expect(200);
            expect(await redis.dbSize()).toBe(1);
          },
          { timeout: 5000, interval: 100 },
        );
      } finally {
        await recovering.close();
        for (const socket of sockets) socket.destroy();
        proxy.close();
      }
    });
  });
});
