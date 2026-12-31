import type { INestApplication } from '@nestjs/common';
import { OutboxRelay } from '@nestjs/outbox';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { LateOrdersService } from '../src/orders/late-orders.service.js';
import { OrdersService } from '../src/orders/orders.service.js';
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
import { connectLive } from './support/live-client.js';
import type { LiveClient } from './support/live-client.js';

describe('Live orders', () => {
  const db = openTestDb();
  const clients: LiveClient[] = [];
  let app: INestApplication<App>;
  let ownerId: number;
  let customerId: number;
  let driverId: number;
  let restaurantId: number;

  beforeAll(async () => {
    app = await createTestApp();
    await listenLocally(app);
  });
  beforeEach(async () => {
    await resetDb(db);
    ownerId = await addOwner(db);
    restaurantId = await addRestaurant(db, { ownerId });
    customerId = await addUser(db);
    driverId = await addUser(db, {
      email: 'driver@example.com',
      role: 'driver',
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    for (const { socket } of clients.splice(0)) socket.close();
  });
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const connect = async (userId: number) => {
    const client = await connectLive(app, await tokenFor(app, userId));
    clients.push(client);
    return client;
  };
  const post = async (path: string, userId: number) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${await tokenFor(app, userId)}`)
      .expect(200);
  const byOwner = (action: string, id: number) =>
    post(`/restaurants/${restaurantId}/orders/${id}/${action}`, ownerId);
  const newOrder = (status: 'pending_payment' | 'paid' | 'ready') =>
    addOrder(db, { customerId, restaurantId, status });
  const markPaid = (id: number) =>
    db.transaction((tx) => app.get(OrdersService).markPaid(tx, id, 24900));
  /** Sends what waits in the outbox, and gives it time to arrive. */
  const deliver = async () => {
    const result = await app.get(OutboxRelay).runOnce();
    await new Promise((resolve) => setTimeout(resolve, 50));
    return result;
  };
  const waiting = () =>
    db.$count(sql`nest_outbox.messages where topic = 'order.changed'`);

  it('tells the customer and the owner about every change', async () => {
    const people = [await connect(customerId), await connect(ownerId)];
    const id = await newOrder('pending_payment');

    await markPaid(id);
    await deliver();
    await byOwner('accept', id);
    await deliver();
    await byOwner('ready', id);
    await deliver();

    for (const { received } of people) {
      expect(received.map(({ orderId, status }) => [orderId, status])).toEqual([
        [id, 'paid'],
        [id, 'accepted'],
        [id, 'ready'],
      ]);
      const times = received.map(({ changedAt }) => changedAt);
      expect(times).toEqual([...times].sort());
    }
  });

  it('says the same time as the order itself', async () => {
    const { received } = await connect(customerId);
    const id = await newOrder('paid');

    await byOwner('accept', id);
    await deliver();

    const [{ statusChangedAt }] = await db.select().from(orders);
    // Nothing else: not the address, the amount or who did it.
    expect(received).toEqual([
      {
        orderId: id,
        status: 'accepted',
        changedAt: statusChangedAt.toISOString(),
      },
    ]);
  });

  it('tells the driver after they claimed the order', async () => {
    const { received } = await connect(driverId);
    const id = await newOrder('ready');
    await post(`/deliveries/${id}/claim`, driverId);

    await post(`/deliveries/${id}/pick-up`, driverId);
    await deliver();
    await post(`/deliveries/${id}/deliver`, driverId);
    await deliver();

    expect(received.map(({ status }) => status)).toEqual([
      'picked_up',
      'delivered',
    ]);
  });

  it('tells about a cancelled order, by the customer or by the clock', async () => {
    const { received } = await connect(ownerId);
    const byCustomer = await newOrder('pending_payment');
    await post(`/orders/${byCustomer}/cancel`, customerId);
    const late = await newOrder('pending_payment');
    await db
      .update(orders)
      .set({ statusChangedAt: sql`now() - interval '1 hour'` });
    await app.get(LateOrdersService).cancelUnpaid();
    await deliver();

    expect(
      received.map(({ orderId, status }) => `${orderId} ${status}`).sort(),
    ).toEqual([`${byCustomer} cancelled`, `${late} cancelled`]);
  });

  it('tells nobody else', async () => {
    const otherOwner = await addOwner(db, 'other@example.com');
    await addRestaurant(db, { ownerId: otherOwner, name: 'Other' });
    const others = [
      await connect(otherOwner),
      await connect(await addUser(db, { email: 'neighbour@example.com' })),
      // Not their order.
      await connect(driverId),
      await connect(
        await addUser(db, { email: 'admin@example.com', role: 'admin' }),
      ),
    ];

    await byOwner('accept', await newOrder('paid'));
    await deliver();

    for (const { received } of others) expect(received).toEqual([]);
  });

  it('tells nobody when the transaction fails', async () => {
    const id = await newOrder('pending_payment');

    await expect(
      db.transaction(async (tx) => {
        await app.get(OrdersService).markPaid(tx, id, 24900);
        throw new Error('The database is gone');
      }),
    ).rejects.toThrow('The database is gone');

    expect(await waiting()).toBe(0);
  });

  it('tells nothing when nothing changed', async () => {
    const id = await newOrder('ready');

    await request(app.getHttpServer())
      .post(`/orders/${id}/cancel`)
      .set('Authorization', `Bearer ${await tokenFor(app, customerId)}`)
      .expect(409);

    expect(await waiting()).toBe(0);
  });

  it('is done with an update that nobody is connected for', async () => {
    await byOwner('accept', await newOrder('paid'));

    expect(await deliver()).toMatchObject({ published: 1, retried: 0 });

    expect(await waiting()).toBe(0);
  });
});
