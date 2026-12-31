import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { envSchema } from '../src/config/env.js';
import { appWithSettings, createTestApp } from './support/app.js';

const PAGE = 'http://localhost:4200';

describe('CORS', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const { CORS_ORIGINS } = envSchema.parse({
      ...process.env,
      CORS_ORIGINS: `${PAGE}, https://app.example.com`,
    });
    app = await appWithSettings({ CORS_ORIGINS });
  });
  afterAll(() => app.close());

  const from = (origin: string, server = app) =>
    request(server.getHttpServer()).get('/restaurants').set('Origin', origin);

  it('lets only the origins in CORS_ORIGINS read an answer', async () => {
    const allowed = await from(PAGE);
    expect(allowed.headers['access-control-allow-origin']).toBe(PAGE);

    const second = await from('https://app.example.com');
    expect(second.headers['access-control-allow-origin']).toBe(
      'https://app.example.com',
    );

    for (const origin of ['https://evil.example', `${PAGE}.evil.example`]) {
      const { headers } = await from(origin);
      expect(headers['access-control-allow-origin']).toBeUndefined();
    }
  });

  it('answers the question a browser asks before a request with a token', async () => {
    const { status, headers } = await request(app.getHttpServer())
      .options('/me/devices')
      .set('Origin', PAGE)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization,content-type');

    expect(status).toBe(204);
    expect(headers['access-control-allow-origin']).toBe(PAGE);
    expect(headers['access-control-allow-headers']).toContain('authorization');
  });

  it('also lets the page read an error', async () => {
    const { status, headers } = await request(app.getHttpServer())
      .get('/me')
      .set('Origin', PAGE);

    expect(status).toBe(401);
    expect(headers['access-control-allow-origin']).toBe(PAGE);
  });

  it('allows no other page without CORS_ORIGINS', async () => {
    const closed = await createTestApp();
    try {
      const { headers } = await from(PAGE, closed);
      expect(headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await closed.close();
    }
  });
});
