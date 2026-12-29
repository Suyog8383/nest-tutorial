import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp } from './support/app.js';
import { openTestDb, resetDb } from './support/db.js';

const asha = { email: 'asha@example.com', password: 'example password' };

describe('Rate limits', () => {
  const db = openTestDb();
  let app: INestApplication<App>;

  // A new app for every test: the counters live in its memory.
  beforeEach(async () => {
    await resetDb(db);
    app = await createTestApp({ throttle: true });
  });
  afterEach(() => app.close());
  afterAll(() => db.$client.end());

  const post = (path: string, body: object) =>
    request(app.getHttpServer()).post(path).send(body);
  const signUp = (email: string) =>
    post('/auth/sign-up', { ...asha, email, name: 'Test' });
  const wrongLogin = (email: string) =>
    post('/auth/token', { email, password: 'wrong' });

  it('answers 429 to the sixth login for one email, even with the right password', async () => {
    await signUp(asha.email).expect(201);
    for (let i = 0; i < 5; i++) await wrongLogin(asha.email).expect(401);

    await post('/auth/token', asha).expect(429);
    // Pretending to be another address doesn't help.
    await post('/auth/token', asha)
      .set('X-Forwarded-For', '203.0.113.7')
      .expect(429);
  });

  it('counts ASHA@example.com and " asha@example.com " as one email', async () => {
    for (let i = 0; i < 5; i++)
      await wrongLogin('ASHA@example.com').expect(401);

    await wrongLogin(' asha@example.com ').expect(429);
  });

  it('still lets another email log in', async () => {
    await signUp(asha.email).expect(201);
    for (let i = 0; i < 6; i++) await wrongLogin('other@example.com');

    await post('/auth/token', asha).expect(200);
  });

  it('answers 429 to the 31st login from one address, whatever the email', async () => {
    for (let i = 0; i < 30; i++) {
      await wrongLogin(`user${i}@example.com`).expect(401);
    }

    await wrongLogin('user30@example.com').expect(429);
  });

  it('answers 429 to the eleventh sign-up from one address', async () => {
    for (let i = 0; i < 10; i++) {
      await signUp(`user${i}@example.com`).expect(201);
    }

    await signUp('user10@example.com').expect(429);
  });

  it('answers 429 after 100 requests in a minute, bad tokens included', async () => {
    const me = () =>
      request(app.getHttpServer()).get('/me').set('Authorization', 'Bearer x');
    for (let i = 0; i < 100; i++) await me().expect(401);

    await me().expect(429);
  });

  it('answers 400, not 500, when email is not text', async () => {
    await post('/auth/token', { ...asha, email: 5 }).expect(400);
    await post('/auth/token', { ...asha, email: { a: 1 } }).expect(400);
    await post('/auth/token', []).expect(400);
  });
});
