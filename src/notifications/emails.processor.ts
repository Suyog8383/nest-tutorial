import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Mailer, MailError } from '@nestjs/mail';
import { UnrecoverableError } from 'bullmq';
import type { Job } from 'bullmq';
import { AdminMail } from './admin.mail.js';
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
    const options = {
      // The same Message-ID each time, so a mail program can drop a copy.
      idempotencyKey: id,
      // The queue tries again, over minutes instead of seconds.
      retry: false as const,
    };
    try {
      if (data.kind === 'failed-refunds') {
        const to = await this.admins();
        await this.mailer.send(AdminMail, { ...options, to, data });
        return;
      }

      const order = await this.notifications.findOrder(data.orderId);
      if (!order) throw new UnrecoverableError('The order is gone');
      if (data.kind === 'no-driver') {
        // A driver came in the meantime.
        if (!order.needsDriver) return;
        const { restaurant } = order;
        const to = await this.admins();
        await this.mailer.send(AdminMail, {
          ...options,
          to,
          data: { ...data, restaurant },
        });
        return;
      }
      // A late email would be wrong now. Another one tells what happened.
      if (data.kind === 'order-paid' && order.isCancelled) return;
      await this.mailer.send(OrderMail, {
        ...options,
        to: { address: order.customer.email },
        data: { kind: data.kind, order },
      });
    } catch (error) {
      throw withoutAddress(error);
    }
  }

  /**
   * One email to all of them. With one email each, a retry would send some of
   * them a second one.
   */
  private async admins(): Promise<{ address: string }[]> {
    const emails = await this.notifications.listAdminEmails();
    if (emails.length === 0) throw new UnrecoverableError('No admin to tell');
    return emails.map((address) => ({ address }));
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<EmailJob> | undefined, { message }: Error): void {
    if (!job) return;
    const { data } = job;
    const order = 'orderId' in data ? ` for order ${data.orderId}` : '';
    const about = `${data.kind}${order}: ${message}`;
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
