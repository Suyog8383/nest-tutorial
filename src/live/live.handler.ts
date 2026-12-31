import { Injectable } from '@nestjs/common';
import { OnOutboxMessage } from '@nestjs/outbox';
import { ORDER_CHANGED } from '../orders/order-events.js';
import type { OrderChangedMessage } from '../orders/order-events.js';
import { OrdersService } from '../orders/orders.service.js';
import { LiveGateway } from './live.gateway.js';

/** Passes every change of an order on to the people it is about. */
@Injectable()
export class LiveHandler {
  constructor(
    private readonly orders: OrdersService,
    private readonly gateway: LiveGateway,
  ) {}

  /**
   * Nobody checks whether an update arrived: a client that was away asks for
   * the order when it connects again.
   */
  @OnOutboxMessage(ORDER_CHANGED, { consumer: 'live-update' })
  async send({
    orderId,
    status,
    changedAt,
  }: OrderChangedMessage): Promise<void> {
    const people = await this.orders.findPeople(orderId);
    if (!people) return;
    const { customerId, ownerId, driverId } = people;
    const userIds = [customerId, ownerId, ...(driverId ? [driverId] : [])];
    this.gateway.send(userIds, { orderId, status, changedAt });
  }
}
