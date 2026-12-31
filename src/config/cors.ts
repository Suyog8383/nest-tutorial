import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from './env.js';

/**
 * A browser hides our answers from pages of other websites. This names the
 * pages that may read them. It protects browser users, not the API: curl and
 * phone apps don't ask.
 */
export function setupCors(app: INestApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const origin = config.get('CORS_ORIGINS', { infer: true });
  if (origin.length === 0) return;
  app.enableCors({
    origin,
    // A page can't read these without permission.
    exposedHeaders: ['Retry-After', 'Idempotent-Replayed'],
    // How long a browser remembers our permission, in seconds.
    maxAge: 600,
  });
}
