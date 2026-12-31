import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { asc, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { orderItems, orders, restaurants, users } from '../db/schema.js';

export type OrderForEmail = {
  id: number;
  totalPaise: number;
  restaurant: string;
  /** Cooked, and no driver has claimed it. */
  needsDriver: boolean;
  /** By anyone, for any reason. */
  isCancelled: boolean;
  customer: { name: string; email: string };
  items: { name: string; pricePaise: number; quantity: number }[];
};

@Injectable()
export class NotificationsRepository {
  constructor(@InjectDrizzle() private readonly db: NodePgDatabase) {}

  async findOrder(id: number): Promise<OrderForEmail | null> {
    const [row] = await this.db
      .select({
        id: orders.id,
        totalPaise: orders.totalPaise,
        restaurant: restaurants.name,
        status: orders.status,
        driverId: orders.driverId,
        customer: { name: users.name, email: users.email },
      })
      .from(orders)
      .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
      .innerJoin(users, eq(users.id, orders.customerId))
      .where(eq(orders.id, id));
    if (!row) return null;
    const { status, driverId, ...order } = row;
    const items = await this.db
      .select({
        name: orderItems.name,
        pricePaise: orderItems.pricePaise,
        quantity: orderItems.quantity,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, id))
      .orderBy(asc(orderItems.id));
    const needsDriver = status === 'ready' && driverId === null;
    const isCancelled = status === 'cancelled' || status === 'rejected';
    return { ...order, needsDriver, isCancelled, items };
  }

  async listAdminEmails(): Promise<string[]> {
    const rows = await this.db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.role, 'admin'))
      .orderBy(asc(users.id));
    return rows.map(({ email }) => email);
  }
}
