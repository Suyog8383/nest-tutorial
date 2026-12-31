import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import type { Job } from 'bullmq';
import { DevicesService } from '../devices/devices.service.js';
import { messageFor, receiverOf } from './order-pushes.js';
import { isTooLate, PUSH_QUEUE } from './push-job.js';
import type { PushJob } from './push-job.js';
import { PushRepository } from './push.repository.js';
import { PushError, PushSender } from './push.sender.js';

/** Sends the pushes in the queue. Most of the time it waits for Firebase. */
@Processor(PUSH_QUEUE, { concurrency: 10 })
export class PushProcessor extends WorkerHost {
  private readonly logger = new Logger(PushProcessor.name);

  constructor(
    private readonly devices: DevicesService,
    private readonly orders: PushRepository,
    private readonly sender: PushSender,
  ) {
    super();
  }

  /** Reads everything again: a lot can change while a job waits. */
  async process({ data }: Job<PushJob>): Promise<void> {
    const { deviceId, orderId, status } = data;
    const order = await this.orders.findOrder(orderId);
    // Nobody wants to read "accepted" after "delivered".
    if (!order || order.status !== status) return;
    if (isTooLate(order.statusChangedAt)) return;
    const message = messageFor(status, orderId, order.restaurant);
    if (!message) return;

    // Last, right before sending: somebody else may use this phone now.
    const device = await this.devices.find(deviceId);
    if (!device || device.userId !== receiverOf(status, order)) return;
    const result = await this.send(device, message);
    if (result === 'unknown-device') await this.devices.forget(deviceId);
  }

  /** Redis and the logs keep an error for a day, and it can name the token. */
  private async send(...args: Parameters<PushSender['send']>) {
    try {
      return await this.sender.send(...args);
    } catch (error) {
      if (error instanceof PushError) {
        throw error.isPermanent ? new UnrecoverableError(error.message) : error;
      }
      const { name, code } = error as Error & { code?: unknown };
      throw new Error([name, code].filter(Boolean).join(' '));
    }
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<PushJob> | undefined, { message }: Error): void {
    if (!job) return;
    const { deviceId, orderId, status } = job.data;
    const about = `push "${status}" for order ${orderId} to device ${deviceId}: ${message}`;
    if (job.finishedOn) this.logger.error(`Gave up on ${about}`);
    else this.logger.warn(`Will try again: ${about}`);
  }
}
