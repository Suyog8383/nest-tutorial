import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { orders, restaurants } from '../db/schema.js';

@Injectable()
export class PushRepository {
  constructor(@InjectDrizzle() private readonly db: NodePgDatabase) {}

  /** What a push needs to know. Null when the order is gone. */
  async findOrder(id: number) {
    const [order] = await this.db
      .select({
        status: orders.status,
        statusChangedAt: orders.statusChangedAt,
        customerId: orders.customerId,
        ownerId: restaurants.ownerId,
        restaurant: restaurants.name,
      })
      .from(orders)
      .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
      .where(eq(orders.id, id));
    return order ?? null;
  }
}
