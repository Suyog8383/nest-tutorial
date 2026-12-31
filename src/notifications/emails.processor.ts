import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Mailer, MailError } from '@nestjs/mail';
import { UnrecoverableError } from 'bullmq';
import type { Job } from 'bullmq';
import { EMAILS_QUEUE } from './email-job.js';
import type { EmailJob } from './email-job.js';
import { NotificationsRepository } from './notifications.repository.js';
import { OrderMail } from './order.mail.js';

/**
 * Sends the emails in the queue, 5 at a time. When the app stops after sending
 * one and before noting that, the customer gets it twice. Losing it is worse.
 */
@Processor(EMAILS_QUEUE, { concurrency: 5 })
export class EmailsProcessor extends WorkerHost {
  private readonly logger = new Logger(EmailsProcessor.name);

  constructor(
    private readonly mailer: Mailer,
    private readonly notifications: NotificationsRepository,
  ) {
    super();
  }

  async process({ id, data }: Job<EmailJob>): Promise<void> {
    const order = await this.notifications.findOrder(data.orderId);
    if (!order) throw new UnrecoverableError('The order is gone');
    try {
      await this.mailer.send(OrderMail, {
        to: { address: order.customer.email },
        data: { kind: data.kind, order },
        // The same Message-ID each time, so a mail program can drop a copy.
        idempotencyKey: id,
        // The queue tries again, over minutes instead of seconds.
        retry: false,
      });
    } catch (error) {
      throw withoutAddress(error);
    }
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<EmailJob> | undefined, { message }: Error): void {
    if (!job) return;
    const { kind, orderId } = job.data;
    const about = `${kind} for order ${orderId}: ${message}`;
    if (job.finishedOn) this.logger.error(`Gave up on ${about}`);
    else this.logger.warn(`Will try again: ${about}`);
  }
}

/**
 * Redis and the logs keep this error for days, and a mail server's answer can
 * contain the customer's address.
 */
function withoutAddress(error: unknown): unknown {
  if (!(error instanceof MailError)) return error;
  const text = [error.name, error.code].filter(Boolean).join(' ');
  // A refused address stays refused, so don't try again.
  return error.permanent ? new UnrecoverableError(text) : new Error(text);
}
