import { z } from 'zod';

/** Every setting the app needs. A missing or invalid one stops the startup. */
export const envSchema = z.object({
  APP_ENV: z.enum(['dev', 'qa', 'stage', 'prod']),
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  /** Signs the login tokens. Whoever knows it can log in as anyone. */
  JWT_SECRET: z.string().min(32),
  /** Shows the API docs on /docs, to anyone who can reach the app. */
  API_DOCS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});

export type Env = z.infer<typeof envSchema>;
