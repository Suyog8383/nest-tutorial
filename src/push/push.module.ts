import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { DevicesModule } from '../devices/devices.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { QueuesModule } from '../redis/queues.module.js';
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
    { provide: PushSender, useClass: LogPushSender },
  ],
})
export class PushModule {}
