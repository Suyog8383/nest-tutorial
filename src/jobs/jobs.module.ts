import { Module } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { BullModule, BullRegistrar } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { IdempotencyStoreModule } from '../common/idempotency-store.module.js';
import type { Env } from '../config/env.js';
import { DevicesModule } from '../devices/devices.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { RefundsModule } from '../payments/refunds.module.js';
import { QueuesModule } from '../redis/queues.module.js';
import { CleanupService } from './cleanup.service.js';
import { SCHEDULE_QUEUE, ScheduleProcessor } from './schedule.processor.js';

/** Work that no request asks for. */
@Module({
  imports: [
    QueuesModule,
    BullModule.registerQueue({ name: SCHEDULE_QUEUE }),
    OrdersModule,
    RefundsModule,
    NotificationsModule,
    DevicesModule,
    IdempotencyStoreModule,
  ],
  providers: [ScheduleProcessor, CleanupService],
})
export class JobsModule implements OnModuleInit {
  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly workers: BullRegistrar,
  ) {}

  onModuleInit(): void {
    if (this.config.get('JOBS', { infer: true }) === 'on') {
      this.workers.register();
    }
  }
}
