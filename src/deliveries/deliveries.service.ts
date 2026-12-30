import { ConflictException, Injectable } from '@nestjs/common';
import type { Page, PageQuery } from '../common/page.js';
import { isUniqueViolation } from '../db/unique-violation.js';
import type { Order } from '../orders/orders.schemas.js';
import { OrdersService } from '../orders/orders.service.js';
import { DeliveriesRepository } from './deliveries.repository.js';
import type { AvailableOrders, ListAvailable } from './deliveries.schemas.js';

@Injectable()
export class DeliveriesService {
  constructor(
    private readonly deliveries: DeliveriesRepository,
    private readonly orders: OrdersService,
  ) {}

  listAvailable(query: ListAvailable): Promise<AvailableOrders> {
    return this.deliveries.listAvailable(query);
  }

  listMine(driverId: number, query: PageQuery): Promise<Page<Order>> {
    return this.orders.list({ by: 'driver', userId: driverId }, query);
  }

  async claim(driverId: number, orderId: number): Promise<Order> {
    if (!(await this.tryClaim(driverId, orderId))) {
      // Same answer for taken, not ready and missing.
      throw new ConflictException('This order is not available');
    }
    return this.orders.get(orderId, { by: 'driver', userId: driverId });
  }

  pickUp(driverId: number, orderId: number): Promise<Order> {
    return this.orders.perform('pickUp', orderId, {
      by: 'driver',
      userId: driverId,
    });
  }

  deliver(driverId: number, orderId: number): Promise<Order> {
    return this.orders.perform('deliver', orderId, {
      by: 'driver',
      userId: driverId,
    });
  }

  private async tryClaim(driverId: number, orderId: number): Promise<boolean> {
    try {
      return await this.deliveries.claim(driverId, orderId);
    } catch (error) {
      if (isUniqueViolation(error, 'orders_one_active_per_driver')) {
        throw new ConflictException('Finish your current delivery first');
      }
      throw error;
    }
  }
}
