import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { OnOutboxMessage } from '@nestjs/outbox';
import type { OutboxHandlerContext } from '@nestjs/outbox';
import type { Queue } from 'bullmq';
import { DevicesService } from '../devices/devices.service.js';
import { ORDER_CHANGED } from '../orders/order-events.js';
import type { OrderChangedMessage } from '../orders/order-events.js';
import { OrdersService } from '../orders/orders.service.js';
import { within } from '../redis/within.js';
import { needsPush, receiverOf } from './order-pushes.js';
import { isTooLate, PUSH_QUEUE } from './push-job.js';
import type { PushJob } from './push-job.js';

const DAY_S = 24 * 60 * 60;
/** Refunds wait in the same outbox, so don't wait long for Redis. */
const PATIENCE_MS = 2000;

/** Makes one job for each device of the person who should know. */
@Injectable()
export class PushHandler {
  constructor(
    @InjectQueue(PUSH_QUEUE) private readonly queue: Queue<PushJob>,
    private readonly orders: OrdersService,
    private readonly devices: DevicesService,
  ) {}

  /** When this throws, the outbox keeps the message and tries again later. */
  @OnOutboxMessage(ORDER_CHANGED, { consumer: 'queue-push' })
  async enqueue(
    change: OrderChangedMessage,
    { message }: OutboxHandlerContext,
  ): Promise<void> {
    const { orderId, status, changedAt } = change;
    if (!needsPush(change) || isTooLate(new Date(changedAt))) return;
    const people = await this.orders.findPeople(orderId);
    const userId = people && receiverOf(status, people);
    if (!userId) return;
    const deviceIds = await this.devices.listIds(userId);
    if (deviceIds.length === 0) return;

    const adding = this.queue.addBulk(
      deviceIds.map((deviceId) => ({
        name: status,
        data: { deviceId, orderId, status },
        opts: {
          // The outbox can bring a message twice. The same id makes one job.
          jobId: `${message.id}-${deviceId}`,
          // Waits 10 s, 20 s, 40 s and 80 s: 2.5 minutes in total.
          attempts: 5,
          backoff: { type: 'exponential', delay: 10_000 },
          removeOnComplete: { age: DAY_S },
          removeOnFail: { age: DAY_S },
        },
      })),
    );
    await within(PATIENCE_MS, adding);
  }
}
