import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { refreshTokens, users } from '../src/db/schema.js';
import { createTestApp, tokenFor } from './support/app.js';
import { addUser, openTestDb, resetDb } from './support/db.js';
import { makeJwt, readJwt } from './support/jwt.js';
import { TEST_JWT_SECRET } from './support/test-jwt-secret.js';

const asha = {
  email: 'asha@example.com',
  password: 'correct horse battery',
  name: 'Asha',
};

describe('Auth', () => {
  const db = openTestDb();
  let app: INestApplication<App>;

  beforeAll(async () => {
    app = await createTestApp();
  });
  beforeEach(() => resetDb(db));
  afterAll(async () => {
    await app.close();
    await db.$client.end();
  });

  const post = (path: string, body: object) =>
    request(app.getHttpServer()).post(path).send(body);

  describe('POST /auth/sign-up', () => {
    it('creates a customer and returns no password or hash', async () => {
      const { body } = await post('/auth/sign-up', asha).expect(201);

      expect(body).toEqual({
        id: 1,
        email: 'asha@example.com',
        name: 'Asha',
        role: 'customer',
      });
    });

    it('stores a scrypt hash, not the password', async () => {
      await post('/auth/sign-up', asha).expect(201);

      const [row] = await db.select().from(users);
      expect(row.passwordHash).toMatch(/^\$scrypt\$/);
      expect(row.passwordHash).not.toContain(asha.password);
    });

    it('treats one email in different capitals as one account', async () => {
      await post('/auth/sign-up', {
        ...asha,
        email: ' Asha@Example.com ',
      }).expect(201);

      const { body } = await post('/auth/sign-up', asha).expect(409);
      expect(body).toMatchObject({ message: 'Email already registered' });
    });

    it('gives one 201 and one 409 for two sign-ups at once', async () => {
      const answers = await Promise.all([
        post('/auth/sign-up', asha),
        post('/auth/sign-up', asha),
      ]);

      const codes = answers.map((answer) => answer.status);
      expect(codes.sort((a, b) => a - b)).toEqual([201, 409]);
      expect(await db.$count(users)).toBe(1);
    });

    it.each(['restaurant_owner', 'driver'])('allows role %s', async (role) => {
      const { body } = await post('/auth/sign-up', { ...asha, role });

      expect(body).toMatchObject({ role });
    });

    it.each([
      ['role admin', { ...asha, role: 'admin' }],
      ['no email', { ...asha, email: undefined }],
      ['a bad email', { ...asha, email: 'asha' }],
      ['an 11-character password', { ...asha, password: 'x'.repeat(11) }],
      ['a 129-character password', { ...asha, password: 'x'.repeat(129) }],
      ['an empty name', { ...asha, name: ' ' }],
      ['an extra field', { ...asha, isVerified: true }],
    ])('answers 400 for %s and adds nobody', async (_, body) => {
      await post('/auth/sign-up', body).expect(400);

      expect(await db.$count(users)).toBe(0);
    });
  });

  describe('POST /auth/token and GET /me', () => {
    const me = (token: string) =>
      request(app.getHttpServer())
        .get('/me')
        .set('Authorization', `Bearer ${token}`);
    const login = (email: string, password: string) =>
      post('/auth/token', { email, password });
    const inAnHour = () => Math.floor(Date.now() / 1000) + 3600;

    it('logs in and reads /me with the token', async () => {
      await post('/auth/sign-up', asha).expect(201);

      const { body } = await login(' ASHA@example.com', asha.password).expect(
        200,
      );
      expect(body).toMatchObject({ expiresIn: 900 });

      const { accessToken } = body as { accessToken: string };
      const answer = await me(accessToken).expect(200);
      expect(answer.body).toEqual({
        id: 1,
        email: 'asha@example.com',
        name: 'Asha',
        role: 'customer',
      });
    });

    it('answers 401 for /me without a token', async () => {
      await request(app.getHttpServer()).get('/me').expect(401);
    });

    it('gives the same 401 for every kind of failed login', async () => {
      await post('/auth/sign-up', asha).expect(201);
      await addUser(db, { email: 'no-password@example.com' });

      const wrongPassword = await login(asha.email, 'not her password');
      const unknownEmail = await login('nobody@example.com', asha.password);
      const noPassword = await login('no-password@example.com', asha.password);

      expect(wrongPassword.status).toBe(401);
      expect(wrongPassword.body).toMatchObject({
        message: 'Invalid email or password',
      });
      for (const other of [unknownEmail, noPassword]) {
        expect(other.status).toBe(401);
        expect(other.body).toEqual(wrongPassword.body);
      }
    });

    it.each([
      ['no password', { email: asha.email }],
      ['an email that is not text', { email: 5, password: 'example password' }],
      ['an extra field', { ...asha }],
    ])('answers 400 for a login with %s', async (_, body) => {
      await post('/auth/token', body).expect(400);
    });

    it('accepts only unexpired tokens signed with our secret', async () => {
      const sub = String(await addUser(db));
      const good = makeJwt({ sub, exp: inAnHour() }, TEST_JWT_SECRET);
      const forged = makeJwt({ sub, exp: inAnHour() }, 'y'.repeat(40));
      const expired = makeJwt({ sub, exp: inAnHour() - 7200 }, TEST_JWT_SECRET);

      await me(good).expect(200);
      await me(forged).expect(401);
      await me(expired).expect(401);
    });

    it('refuses a token whose content was changed', async () => {
      const mine = await tokenFor(app, await addUser(db));
      const victim = await addUser(db, { email: 'victim@example.com' });
      const [head, , signature] = mine.split('.');
      const changed = Buffer.from(
        JSON.stringify({ ...readJwt(mine), sub: String(victim) }),
      ).toString('base64url');

      await me(mine).expect(200);
      await me(`${head}.${changed}.${signature}`).expect(401);
    });

    it('answers 401 once the user is deleted', async () => {
      const id = await addUser(db);
      const token = await tokenFor(app, id);
      await me(token).expect(200);

      await db.delete(users).where(eq(users.id, id));

      await me(token).expect(401);
    });

    it('puts no email, name or role in the token', async () => {
      const token = await tokenFor(app, await addUser(db));

      const payload = readJwt(token);
      expect(payload).toMatchObject({ sub: '1' });
      expect(JSON.stringify(payload)).not.toMatch(
        /example\.com|Test User|customer/,
      );
    });
  });

  describe('refresh tokens', () => {
    type Tokens = { accessToken: string; refreshToken: string };
    const refresh = (refreshToken: string) =>
      post('/auth/token/refresh', { refreshToken });
    const logout = (refreshToken: string) =>
      post('/auth/token/revoke', { refreshToken });

    /** Signs up and logs in over HTTP. */
    const loggedIn = async (): Promise<Tokens> => {
      await post('/auth/sign-up', asha).expect(201);
      const { email, password } = asha;
      const { body } = await post('/auth/token', { email, password }).expect(
        200,
      );
      return body as Tokens;
    };

    it('exchanges a refresh token for a new pair that works on /me', async () => {
      const first = await loggedIn();

      const { body } = await refresh(first.refreshToken).expect(200);
      const second = body as Tokens;

      expect(second.refreshToken).not.toBe(first.refreshToken);
      await request(app.getHttpServer())
        .get('/me')
        .set('Authorization', `Bearer ${second.accessToken}`)
        .expect(200);
    });

    it('refuses a refresh token used twice, and the newer one after it', async () => {
      const first = await loggedIn();
      const { body } = await refresh(first.refreshToken).expect(200);

      await refresh(first.refreshToken).expect(401);

      await refresh((body as Tokens).refreshToken).expect(401);
    });

    it('lets only one of two refreshes at once succeed', async () => {
      const { refreshToken } = await loggedIn();

      const answers = await Promise.all([
        refresh(refreshToken),
        refresh(refreshToken),
      ]);

      expect(answers.map((a) => a.status).sort((a, b) => a - b)).toEqual([
        200, 401,
      ]);
      const winner = answers.find((a) => a.status === 200)!.body as Tokens;
      await refresh(winner.refreshToken).expect(401);
    });

    it('stops refreshing after logout', async () => {
      const { refreshToken } = await loggedIn();

      await logout(refreshToken).expect(204);

      await refresh(refreshToken).expect(401);
    });

    describe('as time passes', () => {
      const start = Date.now();
      const day = 24 * 60 * 60 * 1000;
      /** Moves only the clock; timers and the database keep running. */
      const goToDay = (days: number) => vi.setSystemTime(start + days * day);
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'], now: start });
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it('keeps a refresh token for 14 days', async () => {
        const { refreshToken } = await loggedIn();

        goToDay(13.9);
        const { body } = await refresh(refreshToken).expect(200);

        // The new token has its own 14 days.
        goToDay(13.9 + 14.1);
        await refresh((body as Tokens).refreshToken).expect(401);
      });

      it('ends a login after 90 days, even when it was used all the time', async () => {
        let { refreshToken } = await loggedIn();
        for (const days of [13, 26, 39, 52, 65, 78, 89.9]) {
          goToDay(days);
          const { body } = await refresh(refreshToken).expect(200);
          refreshToken = (body as Tokens).refreshToken;
        }

        goToDay(90.1);
        await refresh(refreshToken).expect(401);
      });
    });

    it('answers 204 when logging out with an unknown token', async () => {
      await logout('unknown').expect(204);
    });

    it('does not store the token itself', async () => {
      const { refreshToken } = await loggedIn();

      const rows = await db.select().from(refreshTokens);

      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toContain(refreshToken);
    });

    it.each([
      ['missing', {}],
      ['a number', { refreshToken: 5 }],
      ['empty', { refreshToken: '' }],
      ['sent with an extra field', { refreshToken: 'x', extra: true }],
    ])('answers 400 for a refreshToken that is %s', async (_, body) => {
      await post('/auth/token/refresh', body).expect(400);
      await post('/auth/token/revoke', body).expect(400);
    });
  });
});
