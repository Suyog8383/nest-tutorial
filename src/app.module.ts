import { Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { AuthenticationModule } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_PIPE } from '@nestjs/core';
import { DrizzleModule, getDrizzleToken } from '@nestjs/drizzle';
import { IdempotencyModule } from '@nestjs/idempotency';
import { createObserveModule } from '@nestjs/observe';
import { OutboxModule, OutboxStorage } from '@nestjs/outbox';
import { fromDrizzle, PostgresOutboxStore } from '@nestjs/outbox/postgres';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { WebhooksModule } from '@nestjs/webhooks';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AuthModule } from './auth/auth.module.js';
import { IdempotencyStoreModule } from './common/idempotency-store.module.js';
import { envSchema } from './config/env.js';
import type { Env } from './config/env.js';
import { throttling } from './config/throttling.js';
import { DeliveriesModule } from './deliveries/deliveries.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { LiveModule } from './live/live.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { PushModule } from './push/push.module.js';
import { RestaurantsModule } from './restaurants/restaurants.module.js';
import type { User } from './users/user.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    // Settings come from real environment variables. Locally, the npm scripts
    // load .env into them with --env-file.
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      validationSchema: envSchema,
    }),
    // Migrations are a separate step (npm run db:migrate), never run at startup.
    DrizzleModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        drizzle,
        connection: config.get('DATABASE_URL', { infer: true }),
      }),
    }),
    // Distributed tracing, auto-correlated logs, request/job metrics, error
    // telemetry, alarms, and more — out of the box. Sign up at https://observe.nestjs.com,
    // then run `npx @nestjs/observe link` to write your key pair into .env.
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? 'YOUR_APP_KEY',
      appSecret: process.env.OBSERVE_APP_SECRET ?? 'YOUR_APP_SECRET',
      serviceId: 'demo-nest-project',
    }),
    ThrottlerModule.forRoot(throttling),
    // Closes every route that isn't marked @Public().
    AuthenticationModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        accessToken: {
          key: config.get('JWT_SECRET', { infer: true }),
          ttl: '15m',
        },
        // Each refresh gives a new 14-day token. After 90 days, log in again.
        refreshToken: { ttl: '14d', absoluteTtl: '90d' },
      }),
    }),
    // After authentication, which finds the user. It refuses every route that
    // doesn't say who may use it, so a forgotten check is closed, not open.
    AuthorizationModule.forRoot(),
    // Messages to send after a commit, and the ids of webhooks already handled.
    OutboxModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        relay: {
          enabled: config.get('OUTBOX_RELAY', { infer: true }) === 'on',
          pollInterval: '1s',
        },
        // Waits 1 s, 2 s, 4 s and so on, up to 15 minutes: 2.5 to 5 hours in
        // total, so an outage of the provider needs no work by hand.
        retry: { attempts: 30, backoff: { delay: '1s', maxDelay: '15m' } },
      }),
    }),
    // We only receive webhooks, so everything for sending them is off.
    WebhooksModule.forRootAsync({
      outgoing: false,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        receivers: {
          payments: {
            scheme: 'standard',
            secret: config.get('PAYMENTS_WEBHOOK_SECRET', { infer: true }),
          },
        },
      }),
    }),
    // For routes with @Idempotent(). Each user has their own keys, so nobody can
    // read another user's answer by sending the same key.
    IdempotencyModule.forRoot({
      scope: ({ user }: { user?: User }) => user && String(user.id),
      ttl: '24h',
    }),
    IdempotencyStoreModule,
    AuthModule,
    RestaurantsModule,
    OrdersModule,
    PaymentsModule,
    DeliveriesModule,
    LiveModule,
    PushModule,
    JobsModule,
  ],
  providers: [
    // Runs before the login check, so guessed tokens count too.
    ThrottlerGuard,
    { provide: APP_GUARD, useExisting: ThrottlerGuard },
    {
      provide: PostgresOutboxStore,
      inject: [getDrizzleToken(), OutboxStorage],
      useFactory: (db: NodePgDatabase, storage: OutboxStorage) =>
        new PostgresOutboxStore(
          // Its tables come from our migrations, like all others.
          { executor: fromDrizzle(db), migrate: false },
          storage,
        ),
    },
    // Global pipe: validates every parameter that declares a `schema`.
    { provide: APP_PIPE, useFactory: () => new StandardSchemaValidationPipe() },
  ],
})
export class AppModule {}
