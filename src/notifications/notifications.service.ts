import { Injectable } from '@nestjs/common';
import { Outbox } from '@nestjs/outbox';
import type { Tx } from '../db/transaction.js';
import type { EmailJob } from './email-job.js';

export const EMAIL_TOPIC = 'email.send';

/**
 * Asks for emails. The message is saved in the caller's transaction, so there
 * is an email exactly when the change it tells about was saved.
 */
@Injectable()
export class NotificationsService {
  constructor(private readonly outbox: Outbox<Tx>) {}

  async email(tx: Tx, job: EmailJob): Promise<void> {
    await this.outbox.add<EmailJob>(tx, { topic: EMAIL_TOPIC, payload: job });
  }
}
