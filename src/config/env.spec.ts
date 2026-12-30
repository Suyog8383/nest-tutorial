import { envSchema } from './env.js';

const valid = {
  APP_ENV: 'dev',
  DATABASE_URL: 'postgres://u:p@localhost:5433/db',
  JWT_SECRET: 'x'.repeat(32),
};

describe('envSchema', () => {
  it('applies defaults', () => {
    expect(envSchema.parse(valid)).toMatchObject({
      PORT: 3000,
      NODE_ENV: 'development',
    });
  });

  it('converts PORT to a number', () => {
    expect(envSchema.parse({ ...valid, PORT: '4000' }).PORT).toBe(4000);
  });

  it('keeps the API docs off unless API_DOCS is "true"', () => {
    const read = (API_DOCS?: string) =>
      envSchema.parse({ ...valid, API_DOCS }).API_DOCS;

    expect(read()).toBe(false);
    expect(read('false')).toBe(false);
    expect(read('true')).toBe(true);
  });

  it.each([
    { ...valid, APP_ENV: 'production' },
    { ...valid, API_DOCS: 'yes' },
    { ...valid, DATABASE_URL: 'mysql://localhost/db' },
    { ...valid, PORT: '70000' },
    { ...valid, JWT_SECRET: undefined },
    { ...valid, JWT_SECRET: 'x'.repeat(31) },
    { APP_ENV: 'dev' },
  ])('rejects %j', (env) => {
    expect(envSchema.safeParse(env).success).toBe(false);
  });
});
