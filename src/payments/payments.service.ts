import { ConflictException, Injectable, Logger } from '@nestjs/common';
import type { Tx } from '../db/transaction.js';
import { OrdersService } from '../orders/orders.service.js';
import { PaymentsRepository } from './payments.repository.js';
import type {
  Payment,
  PaymentEvent,
  StartedPayment,
} from './payments.schemas.js';
import { ProviderClient } from './provider.client.js';
import { RefundsService } from './refunds.service.js';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly orders: OrdersService,
    private readonly payments: PaymentsRepository,
    private readonly provider: ProviderClient,
    private readonly refunds: RefundsService,
  ) {}

  /**
   * Gives the customer a page to pay on. The order can change right after we
   * read it; that is fine, because only the provider's webhook marks it paid.
   */
  async start(customerId: number, orderId: number): Promise<StartedPayment> {
    const order = await this.orders.get(orderId, {
      by: 'customer',
      userId: customerId,
    });
    if (order.status !== 'pending_payment') {
      throw new ConflictException('This order is not waiting for a payment');
    }
    // No transaction is open here: a slow provider must not hold a connection.
    const { id, checkoutUrl } = await this.provider.createPayment(order);
    return { paymentId: id, checkoutUrl };
  }

  /** The order's payments, for its customer. */
  async list(customerId: number, orderId: number): Promise<Payment[]> {
    await this.orders.get(orderId, { by: 'customer', userId: customerId });
    return this.payments.list(orderId);
  }

  /**
   * Saves what the provider tells us. The money really moved, so a payment
   * that can't pay for its order is kept for a refund, never refused.
   */
  async record(tx: Tx, { type, data }: PaymentEvent): Promise<void> {
    const { id: providerPaymentId, reference: orderId, amount } = data;
    // The order stays unpaid, and the customer can try again.
    if (type === 'payment.failed') return;

    if (!(await this.orders.exists(tx, orderId))) {
      this.logger.error(`${providerPaymentId} pays for no order: ${orderId}`);
      return;
    }
    const id = await this.payments.add(tx, {
      orderId,
      providerPaymentId,
      amountPaise: amount,
    });
    if (id === null) return;

    if (await this.orders.markPaid(tx, orderId, amount)) {
      await this.payments.markSucceeded(tx, id);
    } else {
      this.logger.warn(`${providerPaymentId} can't pay for order ${orderId}`);
      await this.refunds.request(tx, id);
    }
  }
}
