import { z } from 'zod';

/** Every setting the app needs. A missing or invalid one stops the startup. */
export const envSchema = z.object({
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
  /** Shows the API docs on /docs, to anyone who can reach the app. */
  API_DOCS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});

export type Env = z.infer<typeof envSchema>;
