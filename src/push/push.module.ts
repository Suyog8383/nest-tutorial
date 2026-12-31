import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { DevicesModule } from '../devices/devices.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { QueuesModule } from '../redis/queues.module.js';
import { createFcmSender } from './fcm.sender.js';
import { LogPushSender } from './log-push.sender.js';
import { PUSH_QUEUE } from './push-job.js';
import { PushHandler } from './push.handler.js';
import { PushProcessor } from './push.processor.js';
import { PushRepository } from './push.repository.js';
import { PushSender } from './push.sender.js';

@Module({
  imports: [
    QueuesModule,
    BullModule.registerQueue({ name: PUSH_QUEUE }),
    OrdersModule,
    DevicesModule,
  ],
  providers: [
    PushHandler,
    PushProcessor,
    PushRepository,
    {
      provide: PushSender,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): PushSender => {
        if (config.get('PUSH', { infer: true }) === 'log') {
          return new LogPushSender();
        }
        return createFcmSender(
          config.get('GOOGLE_APPLICATION_CREDENTIALS', { infer: true }),
        );
      },
    },
  ],
})
export class PushModule {}
