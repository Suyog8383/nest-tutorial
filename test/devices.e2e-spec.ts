import { inspect } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { devices, users } from '../src/db/schema.js';
import { DevicesService } from '../src/devices/devices.service.js';
import { createTestApp, tokenFor } from './support/app.js';
import { addUser, openTestDb, resetDb } from './support/db.js';

describe('Devices', () => {
  const db = openTestDb();
  let app: INestApplication<App>;
  let asha: number;
  let ravi: number;

  beforeAll(async () => {
    app = await createTestApp();
  });
  beforeEach(async () => {
    await resetDb(db);
    asha = await addUser(db, { email: 'asha@example.com' });
    ravi = await addUser(db, { email: 'ravi@example.com' });
  });
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const post = async (userId: number, body: object) =>
    request(app.getHttpServer())
      .post('/me/devices')
      .set('Authorization', `Bearer ${await tokenFor(app, userId)}`)
      .send(body);
  const register = async (userId: number, token: string) => {
    const { status, body } = await post(userId, { token });
    expect(status).toBe(200);
    return (body as { id: number }).id;
  };
  const remove = async (userId: number, id: number) =>
    request(app.getHttpServer())
      .delete(`/me/devices/${id}`)
      .set('Authorization', `Bearer ${await tokenFor(app, userId)}`);

  it('registers a device, and gives the same id the second time', async () => {
    const id = await register(asha, 'phone-token');
    await db.update(devices).set({ lastSeenAt: sql`now() - interval '1 day'` });

    expect(await register(asha, 'phone-token')).toBe(id);

    const [device, ...others] = await db.select().from(devices);
    expect(others).toEqual([]);
    expect(device).toMatchObject({ id, userId: asha, token: 'phone-token' });
    expect(device.lastSeenAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('moves a device to the user who logs in on it now', async () => {
    const id = await register(asha, 'phone-token');

    await register(ravi, 'phone-token');

    const rows = await db.select().from(devices);
    expect(rows.map(({ userId }) => userId)).toEqual([ravi]);
    // It isn't Asha's any more, so Asha can't remove it.
    expect((await remove(asha, id)).status).toBe(404);
  });

  it('gives a device one user when two register it at the same moment', async () => {
    const service = app.get(DevicesService);
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        service.register(i % 2 ? asha : ravi, 'phone-token'),
      ),
    );

    expect(await db.$count(devices)).toBe(1);
  });

  it('keeps the 10 devices seen last', async () => {
    await register(ravi, 'other-user');
    for (let i = 1; i <= 10; i++) await register(asha, `phone-${i}`);
    // The oldest one is used again, so the second one is now the oldest.
    await register(asha, 'phone-1');
    await register(asha, 'phone-11');

    const rows = await db
      .select({ token: devices.token })
      .from(devices)
      .where(eq(devices.userId, asha));
    const tokens = rows.map(({ token }) => token);
    expect(tokens).toHaveLength(10);
    expect(tokens).toContain('phone-1');
    expect(tokens).toContain('phone-11');
    expect(tokens).not.toContain('phone-2');
    expect(await db.$count(devices)).toBe(11);
  });

  it('removes a device', async () => {
    const id = await register(asha, 'phone-token');

    expect((await remove(asha, id)).status).toBe(204);

    expect(await db.$count(devices)).toBe(0);
    expect((await remove(asha, id)).status).toBe(404);
  });

  it("answers 404 for another user's device", async () => {
    const id = await register(asha, 'phone-token');

    expect((await remove(ravi, id)).status).toBe(404);

    expect(await db.$count(devices)).toBe(1);
  });

  it('never shows a token in a response', async () => {
    const first = await post(asha, { token: 'phone-token' });
    const second = await post(asha, { token: 'phone-token' });

    for (const { body } of [first, second]) {
      expect(Object.keys(body as object)).toEqual(['id']);
    }
  });

  it('never shows a token in an error', async () => {
    // Fails in the database: there is no such user.
    const error: unknown = await app
      .get(DevicesService)
      .register(999_999, 'phone-token')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(inspect(error, { depth: 10 })).not.toContain('phone-token');
  });

  it.each([
    {},
    { token: '' },
    { token: 'with space' },
    { token: 'nul\0' },
    { token: 'x'.repeat(1001) },
    { token: 'phone-token', userId: 1 },
  ])('answers 400 for %j', async (body) => {
    expect((await post(asha, body)).status).toBe(400);
  });

  it('answers 401 without a login', async () => {
    await request(app.getHttpServer())
      .post('/me/devices')
      .send({ token: 'phone-token' })
      .expect(401);
  });

  it('forgets the devices of a deleted user', async () => {
    await register(asha, 'phone-token');

    await db.delete(users).where(eq(users.id, asha));

    expect(await db.$count(devices)).toBe(0);
  });
});
