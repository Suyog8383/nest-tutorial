import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule, ObserveInstrument } from './app.module.js';
import { setupApiDocs } from './config/api-docs.js';
import { setupCors } from './config/cors.js';
import type { Env } from './config/env.js';
import { setupLive } from './live/redis-io.adapter.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    instrument: ObserveInstrument,
    // Keeps the exact bytes of each request: webhook signatures cover those.
    rawBody: true,
  });
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  setupCors(app);
  setupLive(app);
  if (config.get('API_DOCS', { infer: true })) setupApiDocs(app);
  // On Ctrl+C or a deploy, finish the running work and close connections.
  app.enableShutdownHooks();
  await app.listen(config.get('PORT', { infer: true }));
}
await bootstrap();
