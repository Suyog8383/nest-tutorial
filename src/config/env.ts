import { z } from 'zod';

/** `https://app.example.com`: no path, and no `/` at the end. */
const originSchema = z
  .string()
  .regex(/^https?:/)
  .refine(
    (url) => URL.canParse(url) && new URL(url).origin === url,
    'must be only an origin',
  );

/** Every setting the app needs. A missing or invalid one stops the startup. */
export const envSchema = z
  .object({
    APP_ENV: z.enum(['dev', 'qa', 'stage', 'prod']),
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    /** For the cache and the jobs. The app also works while Redis is down. */
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    /** Signs the login tokens. Whoever knows it can log in as anyone. */
    JWT_SECRET: z.string().min(32),
    /** The payment provider's API, and our key there. */
    PAYMENTS_API_URL: z.url({ protocol: /^https?$/ }),
    PAYMENTS_API_KEY: z.string().min(1),
    /** Checks that a webhook really comes from the payment provider. */
    PAYMENTS_WEBHOOK_SECRET: z.string().regex(/^whsec_[A-Za-z0-9+/]{32,}=*$/),
    /** Sends outbox messages. Tests turn it off and send them by hand. */
    OUTBOX_RELAY: z.enum(['on', 'off']).default('on'),
    /** Runs scheduled jobs and sends emails and pushes in this process. */
    JOBS: z.enum(['on', 'off']).default('on'),
    /** The mail server, and the sender of our emails. */
    SMTP_URL: z.url({ protocol: /^smtps?$/ }),
    MAIL_FROM: z.string().min(3),
    /** Only for Floci on your computer. Empty means real AWS. */
    S3_ENDPOINT: z
      .literal('')
      .transform(() => undefined)
      .or(z.url({ protocol: /^https?$/ }))
      .optional(),
    /** Where the photos of dishes are stored. */
    S3_REGION: z.string().min(1),
    S3_BUCKET: z.string().min(3),
    /** Where browsers fetch the photos. */
    PHOTOS_URL: z.url({ protocol: /^https?$/ }),
    /** Web pages that may call the API, with commas between. Empty: none. */
    CORS_ORIGINS: z
      .string()
      .default('')
      .transform((list) =>
        list
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      )
      .pipe(z.array(originSchema)),
    /** `log` writes a line instead of sending. `fcm` sends through Firebase. */
    PUSH: z.enum(['log', 'fcm']).default('log'),
    /** The path of Firebase's service account key, outside this project. */
    GOOGLE_APPLICATION_CREDENTIALS: z.string().default(''),
    /** Shows the API docs on /docs, to anyone who can reach the app. */
    API_DOCS: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
  })
  .refine((env) => env.PUSH === 'log' || env.GOOGLE_APPLICATION_CREDENTIALS, {
    path: ['GOOGLE_APPLICATION_CREDENTIALS'],
    message: 'PUSH=fcm needs the path of a key file',
  });

export type Env = z.infer<typeof envSchema>;
