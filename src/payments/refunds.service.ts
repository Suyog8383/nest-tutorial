import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { Outbox, OutboxDeadLetters } from '@nestjs/outbox';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Tx } from '../db/transaction.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PaymentsRepository } from './payments.repository.js';
import type { FailedRefund } from './payments.schemas.js';
import { errorForAdmin } from './refund-error.js';

export const REFUND_TOPIC = 'payment.refund';
/** How many failed refunds an admin sees at once. */
const SHOWN = 50;
export type RefundMessage = { paymentId: number };

/**
 * Asks for refunds. Nothing is sent here: the message is saved in the caller's
 * transaction, so it exists exactly when the change that needs it does. The
 * outbox sends it after the commit, also when the app crashes in between.
 */
@Injectable()
export class RefundsService {
  constructor(
    @InjectDrizzle() private readonly db: NodePgDatabase,
    private readonly payments: PaymentsRepository,
    private readonly outbox: Outbox<Tx>,
    private readonly deadLetters: OutboxDeadLetters,
    private readonly notifications: NotificationsService,
  ) {}

  /** Gives back what was paid for an order. Does nothing for an unpaid one. */
  async refundOrder(tx: Tx, orderId: number): Promise<void> {
    for (const id of await this.payments.startRefunds(tx, orderId)) {
      await this.request(tx, id);
    }
  }

  /** For a payment that is already saved as `refund_pending`. */
  async request(tx: Tx, paymentId: number): Promise<void> {
    await this.outbox.add<RefundMessage>(tx, {
      topic: REFUND_TOPIC,
      payload: { paymentId },
    });
  }

  /** Refunds that were given up, newest first, at most 50. */
  async listFailed(): Promise<FailedRefund[]> {
    const messages = await this.deadLetters.list({
      topic: REFUND_TOPIC,
      limit: SHOWN,
    });
    const paymentIdOf = ({ payload }: { payload: unknown }) =>
      (payload as RefundMessage).paymentId;
    // One query for all payments, not one for each.
    const payments = await this.payments.findMany(messages.map(paymentIdOf));
    return messages.flatMap((message) => {
      const paymentId = paymentIdOf(message);
      const payment = payments.get(paymentId);
      if (!payment) return [];
      return {
        id: message.id,
        paymentId,
        ...payment,
        error: errorForAdmin(message.lastError),
        failedAt: new Date(message.failedAt).toISOString(),
      };
    });
  }

  /** Emails the admins when refunds were given up. */
  async reportFailed(): Promise<void> {
    const { length } = await this.deadLetters.list({
      topic: REFUND_TOPIC,
      limit: SHOWN + 1,
    });
    if (length === 0) return;
    const count = length > SHOWN ? `more than ${SHOWN}` : String(length);
    await this.db.transaction((tx) =>
      this.notifications.email(tx, { kind: 'failed-refunds', count }),
    );
  }

  /** Puts the message back in the outbox, with 30 new tries. */
  async retryFailed(id: string): Promise<void> {
    const count = await this.deadLetters.requeue({
      ids: [id],
      topic: REFUND_TOPIC,
    });
    if (count === 0) throw new NotFoundException('Failed refund not found');
  }
}
