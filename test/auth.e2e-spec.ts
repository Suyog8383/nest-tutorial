import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { users } from '../src/db/schema.js';
import { createTestApp } from './support/app.js';
import { openTestDb, resetDb } from './support/db.js';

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
});
