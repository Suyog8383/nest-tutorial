import { ConflictException, Injectable } from '@nestjs/common';
import { OrdersService } from '../orders/orders.service.js';
import type { StartedPayment } from './payments.schemas.js';
import { ProviderClient } from './provider.client.js';

@Injectable()
export class PaymentsService {
  constructor(
    private readonly orders: OrdersService,
    private readonly provider: ProviderClient,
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
}
