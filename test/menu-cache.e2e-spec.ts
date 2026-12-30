import { connect, createServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { dishes, restaurants } from '../src/db/schema.js';
import { createTestApp, tokenFor } from './support/app.js';
import {
  addDish,
  addOwner,
  addRestaurant,
  openTestDb,
  resetDb,
} from './support/db.js';
import { openTestRedis } from './support/redis.js';

type MenuBody = { dishes: { name: string; pricePaise: number }[] };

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

  describe('when Redis has a problem', () => {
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
