import { Injectable, NotFoundException } from '@nestjs/common';
import { Outbox, OutboxDeadLetters } from '@nestjs/outbox';
import type { Tx } from '../db/transaction.js';
import { PaymentsRepository } from './payments.repository.js';
import type { FailedRefund } from './payments.schemas.js';
import { errorForAdmin } from './refund-error.js';

export const REFUND_TOPIC = 'payment.refund';
export type RefundMessage = { paymentId: number };

/**
 * Asks for refunds. Nothing is sent here: the message is saved in the caller's
 * transaction, so it exists exactly when the change that needs it does. The
 * outbox sends it after the commit, also when the app crashes in between.
 */
@Injectable()
export class RefundsService {
  constructor(
    private readonly payments: PaymentsRepository,
    private readonly outbox: Outbox<Tx>,
    private readonly deadLetters: OutboxDeadLetters,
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
      limit: 50,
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

  /** Puts the message back in the outbox, with 10 new tries. */
  async retryFailed(id: string): Promise<void> {
    const count = await this.deadLetters.requeue({
      ids: [id],
      topic: REFUND_TOPIC,
    });
    if (count === 0) throw new NotFoundException('Failed refund not found');
  }
}
