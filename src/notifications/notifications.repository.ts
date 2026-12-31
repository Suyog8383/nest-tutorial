import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { asc, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { orderItems, orders, restaurants, users } from '../db/schema.js';

export type OrderForEmail = {
  id: number;
  totalPaise: number;
  restaurant: string;
  customer: { name: string; email: string };
  items: { name: string; pricePaise: number; quantity: number }[];
};

@Injectable()
export class NotificationsRepository {
  constructor(@InjectDrizzle() private readonly db: NodePgDatabase) {}

  async findOrder(id: number): Promise<OrderForEmail | null> {
    const [order] = await this.db
      .select({
        id: orders.id,
        totalPaise: orders.totalPaise,
        restaurant: restaurants.name,
        customer: { name: users.name, email: users.email },
      })
      .from(orders)
      .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
      .innerJoin(users, eq(users.id, orders.customerId))
      .where(eq(orders.id, id));
    if (!order) return null;
    const items = await this.db
      .select({
        name: orderItems.name,
        pricePaise: orderItems.pricePaise,
        quantity: orderItems.quantity,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, id))
      .orderBy(asc(orderItems.id));
    return { ...order, items };
  }
}
