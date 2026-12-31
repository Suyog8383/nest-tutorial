import { envSchema } from './env.js';

const valid = {
  APP_ENV: 'dev',
  DATABASE_URL: 'postgres://u:p@localhost:5433/db',
  REDIS_URL: 'redis://localhost:6380',
  JWT_SECRET: 'x'.repeat(32),
  SMTP_URL: 'smtp://localhost:1025',
  MAIL_FROM: 'Food Delivery <orders@example.com>',
  PAYMENTS_API_URL: 'http://localhost:4000',
  PAYMENTS_API_KEY: 'example',
  PAYMENTS_WEBHOOK_SECRET: 'whsec_ZXhhbXBsZSBvbmx5LCBub3QgYSByZWFsIG9uZQ==',
};

describe('envSchema', () => {
  it('applies defaults', () => {
    expect(envSchema.parse(valid)).toMatchObject({
      PORT: 3000,
      NODE_ENV: 'development',
      OUTBOX_RELAY: 'on',
      JOBS: 'on',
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

  it('refuses a webhook secret that does not start with whsec_', () => {
    const PAYMENTS_WEBHOOK_SECRET = 'ZXhhbXBsZSBvbmx5LCBub3QgYSByZWFsIG9uZQ==';

    expect(
      envSchema.safeParse({ ...valid, PAYMENTS_WEBHOOK_SECRET }).success,
    ).toBe(false);
  });

  it.each([
    { ...valid, APP_ENV: 'production' },
    { ...valid, API_DOCS: 'yes' },
    { ...valid, OUTBOX_RELAY: 'yes' },
    { ...valid, JOBS: 'yes' },
    { ...valid, DATABASE_URL: 'mysql://localhost/db' },
    { ...valid, PORT: '70000' },
    { ...valid, REDIS_URL: undefined },
    { ...valid, REDIS_URL: 'http://localhost:6380' },
    { ...valid, SMTP_URL: 'http://localhost:1025' },
    { ...valid, MAIL_FROM: undefined },
    { ...valid, JWT_SECRET: undefined },
    { ...valid, JWT_SECRET: 'x'.repeat(31) },
    { ...valid, PAYMENTS_API_URL: 'ftp://localhost' },
    { ...valid, PAYMENTS_API_KEY: '' },
    { ...valid, PAYMENTS_WEBHOOK_SECRET: undefined },
    { APP_ENV: 'dev' },
  ])('rejects %j', (env) => {
    expect(envSchema.safeParse(env).success).toBe(false);
  });
});
