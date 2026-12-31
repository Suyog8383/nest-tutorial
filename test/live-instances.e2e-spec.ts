import type { INestApplication } from '@nestjs/common';
import { Redis } from 'ioredis';
import type { App } from 'supertest/types.js';
import { LiveGateway } from '../src/live/live.gateway.js';
import type { OrderChanged } from '../src/orders/order-events.js';
import { appWithSettings, listenLocally, tokenFor } from './support/app.js';
import { addUser, openTestDb, resetDb } from './support/db.js';
import { connectLive } from './support/live-client.js';
import type { LiveClient } from './support/live-client.js';
import { RedisProxy } from './support/redis-proxy.js';

describe('Live updates with two instances of the app', () => {
  const db = openTestDb();
  const apps: INestApplication<App>[] = [];
  const clients: LiveClient[] = [];
  const proxy = new RedisProxy();
  let userId: number;

  beforeEach(async () => {
    await resetDb(db);
    userId = await addUser(db);
    await proxy.start();
  });
  afterEach(async () => {
    for (const { socket } of clients.splice(0)) socket.close();
    await Promise.all(apps.splice(0).map((app) => app.close()));
    await proxy.stop().catch(() => {}); // a test may have stopped it
  });
  afterAll(() => db.$client.end());

  const start = async (settings: Record<string, string> = {}) => {
    const app = await appWithSettings(settings);
    apps.push(app);
    await listenLocally(app);
    return app;
  };
  const connect = async (app: INestApplication) => {
    const client = await connectLive(app, await tokenFor(app, userId));
    clients.push(client);
    return client;
  };
  const update = (orderId: number): OrderChanged => ({
    orderId,
    status: 'accepted',
    changedAt: '2026-12-31T10:00:00.000Z',
  });
  const send = (app: INestApplication, orderId: number) =>
    app.get(LiveGateway).send([userId], update(orderId));
  const ids = ({ received }: LiveClient) =>
    received.map(({ orderId }) => orderId);
  /** Two instances find each other a moment after they started. */
  const waitUntilLinked = (from: INestApplication, to: LiveClient) =>
    vi.waitFor(
      () => {
        send(from, 0);
        expect(ids(to)).toContain(0);
      },
      { timeout: 4000, interval: 100 },
    );
  const pause = () => new Promise((resolve) => setTimeout(resolve, 150));

  it('reaches a user on the other instance, and each connection once', async () => {
    const [a, b] = [await start(), await start()];
    const [onA, onB] = [await connect(a), await connect(b)];
    await waitUntilLinked(a, onB);
    await waitUntilLinked(b, onA);
    await pause();
    onA.received.length = onB.received.length = 0;

    send(a, 1);
    await pause();
    send(b, 2);
    await pause();

    expect(ids(onA)).toEqual([1, 2]);
    expect(ids(onB)).toEqual([1, 2]);
  });

  it('starts without Redis, reaches its own users, and the others when Redis is back', async () => {
    await proxy.stop();
    const a = await start({ REDIS_URL: proxy.url });
    const b = await start();
    const [onA, onB] = [await connect(a), await connect(b)];

    send(a, 1);
    await pause();
    expect(ids(onA)).toEqual([1]);

    await proxy.start();
    await waitUntilLinked(a, onB);
    // Not sent later: it is old news by now.
    expect(ids(onB)).not.toContain(1);
    await waitUntilLinked(b, onA);
  });

  it('finds the other instance again after Redis was gone', async () => {
    const a = await start({ REDIS_URL: proxy.url });
    const b = await start();
    const [onA, onB] = [await connect(a), await connect(b)];
    await waitUntilLinked(a, onB);

    await proxy.stop();
    await pause();
    send(a, 1);
    await proxy.start();

    await waitUntilLinked(a, onB);
    onA.received.length = 0;
    await waitUntilLinked(b, onA);
  });

  it('notices that Redis went silent, and connects again', async () => {
    const a = await start({ REDIS_URL: proxy.url });
    const b = await start();
    const onA = await connect(a);
    await waitUntilLinked(b, onA);
    proxy.silence();
    onA.received.length = 0;

    await vi.waitFor(
      () => {
        send(b, 1);
        expect(ids(onA)).toContain(1);
      },
      { timeout: 8000, interval: 200 },
    );
  }, 12_000);

  it('does not reach an app that uses another Redis database', async () => {
    const a = await start();
    const onA = await connect(a);
    const channels: string[] = [];
    const listener = new Redis('redis://127.0.0.1:6380/0');
    try {
      await listener.psubscribe('*');
      listener.on('pmessage', (_, channel) => channels.push(channel));
      await vi.waitFor(() => {
        send(a, 1);
        expect(channels.some((name) => name.includes('user:'))).toBe(true);
      });
    } finally {
      listener.disconnect();
    }

    expect(ids(onA)).toContain(1);
    // The channel has the number of the database in its name.
    const ours = channels.filter((name) => name.includes('user:'));
    expect(ours.every((name) => name.startsWith('live:1#'))).toBe(true);
  });

  it('stops while Redis is connected but silent', async () => {
    const a = await start({ REDIS_URL: proxy.url });
    const b = await start();
    const onB = await connect(b);
    await waitUntilLinked(a, onB);
    proxy.silence();

    const before = Date.now();
    await a.close();

    expect(Date.now() - before).toBeLessThan(2000);
  });
});
