import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpClientModule } from '@nestjs/http-client';
import type { Env } from '../config/env.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { FailedRefundsController } from './failed-refunds.controller.js';
import { PaymentPolicy } from './payment.policy.js';
import { PaymentsRepository } from './payments.repository.js';
import { ProviderClient } from './provider.client.js';
import { RefundsHandler } from './refunds.handler.js';
import { RefundsService } from './refunds.service.js';

/** Knows nothing about orders, so the orders module can use it. */
@Module({
  imports: [
    NotificationsModule,
    HttpClientModule.registerAsync({
      name: 'payments',
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        baseUrl: config.get('PAYMENTS_API_URL', { infer: true }),
        headers: {
          authorization: `Bearer ${config.get('PAYMENTS_API_KEY', { infer: true })}`,
        },
        // For each try. After 3 tries the customer gets an error.
        timeout: '5s',
        retry: { attempts: 3 },
      }),
    }),
  ],
  controllers: [FailedRefundsController],
  providers: [
    PaymentPolicy,
    RefundsService,
    RefundsHandler,
    PaymentsRepository,
    ProviderClient,
  ],
  exports: [RefundsService, PaymentsRepository, ProviderClient],
})
export class RefundsModule {}
