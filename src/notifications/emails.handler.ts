import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { OnOutboxMessage } from '@nestjs/outbox';
import type { OutboxHandlerContext } from '@nestjs/outbox';
import type { Queue } from 'bullmq';
import { EMAILS_QUEUE } from './email-job.js';
import type { EmailJob } from './email-job.js';
import { EMAIL_TOPIC } from './notifications.service.js';

const DAY_S = 24 * 60 * 60;
/** Refunds wait in the same outbox, so don't wait long for Redis. */
const PATIENCE_MS = 2000;

/** Moves emails from the outbox to the queue, where slow ones delay nobody. */
@Injectable()
export class EmailsHandler {
  constructor(@InjectQueue(EMAILS_QUEUE) private readonly queue: Queue) {}

  /** When this throws, the outbox keeps the message and tries again later. */
  @OnOutboxMessage(EMAIL_TOPIC, { consumer: 'queue-email' })
  async enqueue(
    job: EmailJob,
    { message }: OutboxHandlerContext,
  ): Promise<void> {
    const adding = this.queue.add(job.kind, job, {
      // The outbox can bring a message twice. The same id makes one job.
      jobId: message.id,
      // Waits 5 s, 10 s, 20 s and so on: about 45 minutes in total.
      attempts: 10,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: { age: DAY_S },
      removeOnFail: { age: 14 * DAY_S },
    });
    await within(PATIENCE_MS, adding);
  }
}

/** Without a connection, adding a job waits until Redis is back. */
async function within(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Redis didn't answer in ${ms} ms`)),
      ms,
    );
  });
  try {
    await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
