import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import type { OpenAPIObject } from '@nestjs/swagger';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { setupApiDocs } from '../src/config/api-docs.js';
import { createTestApp } from './support/app.js';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** Endpoints in the README's first table, such as "post /auth/token". */
function readmeEndpoints(): string[] {
  const readme = readFileSync('README.md', 'utf8');
  const table = readme.split('## Endpoints')[1].split('\n\n')[1];
  return table.split('\n').flatMap((row) => {
    // One cell can hold several: `PATCH`, `DELETE /restaurants/:id`
    const names = [...row.split('|')[1].matchAll(/`([^`]+)`/g)].map(
      (match) => match[1],
    );
    return names.map((name, i) => {
      const [method] = name.split(' ');
      const withPath = names.slice(i).find((n) => n.includes(' ')) ?? '';
      const path = withPath.split(' ')[1].split('?')[0];
      return `${method.toLowerCase()} ${path.replace(/:(\w+)/g, '{$1}')}`;
    });
  });
}

describe('API docs', () => {
  let app: INestApplication<App>;
  let document: OpenAPIObject;

  beforeAll(async () => {
    app = await createTestApp({ beforeInit: setupApiDocs });
    const { body } = await request(app.getHttpServer())
      .get('/docs-json')
      .expect(200);
    document = body as OpenAPIObject;
  });
  afterAll(() => app.close());

  const operations = () =>
    Object.entries(document.paths).flatMap(([path, item]) =>
      Object.entries(item as Record<string, never>).map(
        ([method, operation]) => ({
          name: `${method} ${path}`,
          method: method as Method,
          path,
          operation: operation as NonNullable<(typeof item)['get']>,
        }),
      ),
    );

  it('lists every endpoint in the README, and no others', () => {
    const names = operations().map(({ name }) => name);

    const byName = (a: string, b: string) => a.localeCompare(b);
    expect(names.toSorted(byName)).toEqual(readmeEndpoints().toSorted(byName));
  });

  it('describes the sign-up body from its validation rules', () => {
    const body = document.paths['/auth/sign-up'].post?.requestBody;

    expect(body).toMatchObject({
      content: {
        'application/json': {
          schema: {
            required: ['email', 'password', 'name'],
            properties: {
              password: { minLength: 12, maxLength: 128 },
              role: { enum: ['customer', 'restaurant_owner', 'driver'] },
            },
          },
        },
      },
    });
  });

  it('marks exactly the endpoints that answer 401 without a token as locked', async () => {
    const locked: string[] = [];
    for (const { name, method, path } of operations()) {
      const url = path.replace(/\{\w+\}/g, '1');
      const { status } = await request(app.getHttpServer())[method](url);
      if (status === 401) locked.push(name);
    }

    const marked = operations()
      .filter(({ operation }) => operation.security?.length)
      .map(({ name }) => name);
    expect(marked).toEqual(locked);
    expect(locked).toContain('get /me');
  });

  it('describes the answer of every endpoint that has one', () => {
    const undescribed = operations().filter(({ operation }) => {
      const [status, answer] = Object.entries(operation.responses)[0];
      return status !== '204' && !(answer && 'content' in answer);
    });

    expect(undescribed.map(({ name }) => name)).toEqual([]);
  });

  it('serves the page on /docs', async () => {
    const { text } = await request(app.getHttpServer())
      .get('/docs')
      .expect(200);

    expect(text).toContain('Food delivery API');
  });
});
