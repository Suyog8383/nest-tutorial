import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { LiveGateway } from '../src/live/live.gateway.js';
import type { OrderChanged } from '../src/orders/order-events.js';
import { createTestApp, listenLocally, tokenFor } from './support/app.js';
import { addUser, openTestDb, resetDb } from './support/db.js';
import { makeJwt } from './support/jwt.js';
import { connectLive } from './support/live-client.js';
import type { LiveClient } from './support/live-client.js';
import { TEST_JWT_SECRET } from './support/test-jwt-secret.js';

describe('Live connections', () => {
  const db = openTestDb();
  const clients: LiveClient[] = [];
  let app: INestApplication<App>;
  let userId: number;

  beforeAll(async () => {
    app = await createTestApp();
    await listenLocally(app);
  });
  beforeEach(async () => {
    await resetDb(db);
    userId = await addUser(db);
  });
  afterEach(() => {
    for (const { socket } of clients.splice(0)) socket.close();
  });
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const connect = async (token?: string, to = app) => {
    const client = await connectLive(to, token);
    clients.push(client);
    return client;
  };
  const inSeconds = (seconds: number) =>
    Math.floor(Date.now() / 1000) + seconds;
  const update: OrderChanged = {
    orderId: 7,
    status: 'accepted',
    changedAt: '2026-12-31T10:00:00.000Z',
  };

  it('connects with an access token', async () => {
    const { socket } = await connect(await tokenFor(app, userId));

    expect(socket.connected).toBe(true);
  });

  it.each([
    ['no token', () => undefined],
    ['a wrong token', () => 'nonsense'],
    [
      'a token signed by somebody else',
      () =>
        makeJwt({ sub: String(userId), exp: inSeconds(60) }, 'y'.repeat(40)),
    ],
    [
      'an expired token',
      () =>
        makeJwt({ sub: String(userId), exp: inSeconds(-60) }, TEST_JWT_SECRET),
    ],
    [
      'the token of a deleted user',
      () => makeJwt({ sub: '999', exp: inSeconds(60) }, TEST_JWT_SECRET),
    ],
  ])('refuses %s', async (_, token) => {
    await expect(connect(token())).rejects.toThrow('Unauthorized');
  });

  it('closes the connection when its token expires', async () => {
    const exp = inSeconds(2);
    const client = await connect(
      makeJwt({ sub: String(userId), exp }, TEST_JWT_SECRET),
    );
    expect(client.ended()).toBeNull();

    await vi.waitFor(
      () => expect(client.ended()).toBe('io server disconnect'),
      { timeout: 3000 },
    );

    expect(Date.now()).toBeGreaterThanOrEqual(exp * 1000);
    app.get(LiveGateway).send([userId], update);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(client.received).toEqual([]);
  });

  it('reaches both tabs of one user, and nobody else', async () => {
    const otherId = await addUser(db, { email: 'other@example.com' });
    const tabs = [
      await connect(await tokenFor(app, userId)),
      await connect(await tokenFor(app, userId)),
    ];
    const other = await connect(await tokenFor(app, otherId));

    // The first moment a client can expect updates is right after `connect`.
    app.get(LiveGateway).send([userId, userId], update);

    await vi.waitFor(() => {
      for (const { received } of tabs) expect(received).toEqual([update]);
    });
    expect(other.received).toEqual([]);
  });

  it('sends to nobody when there is nobody to tell', async () => {
    const client = await connect(await tokenFor(app, userId));

    app.get(LiveGateway).send([], update);

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(client.received).toEqual([]);
  });

  it('closes a connection that sends a large message', async () => {
    const client = await connect(await tokenFor(app, userId));

    client.socket.emit('anything', 'x'.repeat(2000));

    await vi.waitFor(() => expect(client.ended()).not.toBeNull());
  });

  it('closes open connections when the app stops', async () => {
    const other = await createTestApp();
    await listenLocally(other);
    const client = await connect(await tokenFor(other, userId), other);

    const before = Date.now();
    await other.close();

    expect(Date.now() - before).toBeLessThan(2000);
    await vi.waitFor(() => expect(client.ended()).not.toBeNull());
  });
});
