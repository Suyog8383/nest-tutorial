import { Injectable, Logger } from '@nestjs/common';
import { HttpResponseError } from '@nestjs/http-client';
import { NonRetryableMessageError, OnOutboxMessage } from '@nestjs/outbox';
import type { OutboxHandlerContext } from '@nestjs/outbox';
import { PaymentsRepository } from './payments.repository.js';
import { ProviderClient } from './provider.client.js';
import { providerProblem } from './refund-error.js';
import { REFUND_TOPIC } from './refunds.service.js';
import type { RefundMessage } from './refunds.service.js';

/** Sends the refunds that are waiting in the outbox. */
@Injectable()
export class RefundsHandler {
  private readonly logger = new Logger(RefundsHandler.name);

  constructor(
    private readonly payments: PaymentsRepository,
    private readonly provider: ProviderClient,
  ) {}

  /**
   * Can run more than once for one refund, for example when the app stops
   * after the provider answered. The provider's idempotency key makes that
   * safe. When this throws, the outbox tries again later.
   */
  @OnOutboxMessage(REFUND_TOPIC, { consumer: 'send-refund' })
  async send(
    { paymentId }: RefundMessage,
    { signal }: OutboxHandlerContext,
  ): Promise<void> {
    const providerPaymentId = await this.payments.findRefundPending(paymentId);
    if (!providerPaymentId) return;

    // No transaction is open here: a slow provider must not hold a connection.
    try {
      await this.provider.refund(providerPaymentId, paymentId, signal);
    } catch (error) {
      // The outbox saves this text, and admins can read it.
      const problem = providerProblem(error);
      if (!problem) throw error;
      throw isRefused(error)
        ? new NonRetryableMessageError(problem, { cause: error })
        : new Error(problem, { cause: error });
    }
    await this.payments.markRefunded(paymentId);
    this.logger.log(`Refunded payment ${paymentId}`);
  }
}

/** The provider said no, and would say it again: trying again can't help. */
function isRefused(error: unknown): boolean {
  return (
    error instanceof HttpResponseError &&
    error.status >= 400 &&
    error.status < 500 &&
    // Our key is wrong (401, 403), too slow, or too many requests: none of
    // these is about this refund, so it can work later.
    ![401, 403, 408, 429].includes(error.status)
  );
}
