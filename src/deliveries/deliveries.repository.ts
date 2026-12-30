import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { orders, restaurants } from '../db/schema.js';
import type { AvailableOrders, ListAvailable } from './deliveries.schemas.js';

/** Cooked, and no driver has claimed it. */
const isAvailable = and(eq(orders.status, 'ready'), isNull(orders.driverId));

@Injectable()
export class DeliveriesRepository {
  constructor(@InjectDrizzle() private readonly db: NodePgDatabase) {}

  /** Longest waiting first. */
  async listAvailable({
    city,
    limit,
  }: ListAvailable): Promise<AvailableOrders> {
    const rows = await this.db
      .select({
        id: orders.id,
        restaurant: {
          id: restaurants.id,
          name: restaurants.name,
          city: restaurants.city,
        },
        // Claiming doesn't change this, so it is still when the food was ready.
        readySince: orders.statusChangedAt,
      })
      .from(orders)
      .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
      .where(
        and(
          isAvailable,
          city ? sql`lower(${restaurants.city}) = lower(${city})` : undefined,
        ),
      )
      .orderBy(asc(orders.statusChangedAt), asc(orders.id))
      .limit(limit);
    return {
      items: rows.map((row) => ({
        ...row,
        readySince: row.readySince.toISOString(),
      })),
    };
  }

  /**
   * Checks and claims in one statement, so only one driver gets the order.
   * False when it isn't available. Fails on `orders_one_active_per_driver`
   * when the driver already has an active order.
   */
  async claim(driverId: number, orderId: number): Promise<boolean> {
    const claimed = await this.db
      .update(orders)
      .set({ driverId })
      .where(and(eq(orders.id, orderId), isAvailable))
      .returning({ id: orders.id });
    return claimed.length > 0;
  }
}
