import { Injectable } from '@nestjs/common';
import { Outbox } from '@nestjs/outbox';
import type { Tx } from '../db/transaction.js';
import { PaymentsRepository } from './payments.repository.js';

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
}
