import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Page, PageQuery } from '../common/page.js';
import { StockService } from '../restaurants/stock.service.js';
import { OrdersRepository } from './orders.repository.js';
import type { Order, PlaceOrder } from './orders.schemas.js';

@Injectable()
export class OrdersService {
  constructor(
    @InjectDrizzle() private readonly db: NodePgDatabase,
    private readonly orders: OrdersRepository,
    private readonly stock: StockService,
  ) {}

  /** All or nothing: any error undoes the taken stock and the order. */
  async place(
    customerId: number,
    { restaurantId, items, deliveryAddress }: PlaceOrder,
  ): Promise<Order> {
    const id = await this.db.transaction(async (tx) => {
      const lines = await this.stock.take(tx, restaurantId, items);
      const totalPaise = lines.reduce(
        (sum, line) => sum + line.pricePaise * line.quantity,
        0,
      );
      return this.orders.create(
        tx,
        { customerId, restaurantId, deliveryAddress, totalPaise },
        lines,
      );
    });
    return this.get(customerId, id);
  }

  list(customerId: number, query: PageQuery): Promise<Page<Order>> {
    return this.orders.listForCustomer(customerId, query);
  }

  async get(customerId: number, id: number): Promise<Order> {
    const order = await this.orders.findForCustomer(customerId, id);
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }
}
