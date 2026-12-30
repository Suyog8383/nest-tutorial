import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { dishes, orderItems, restaurants } from '../db/schema.js';
import type { Tx } from '../db/transaction.js';

export type OrderLine = { dishId: number; quantity: number };

/** A line with the dish's name and price at this moment. */
export type TakenLine = OrderLine & {
  name: string;
  pricePaise: number;
  /** False for a dish without a limit: nothing was taken from it. */
  tookStock: boolean;
};

/** Changes dish quantities, always inside the caller's transaction. */
@Injectable()
export class StockService {
  /**
   * Takes the ordered pieces. Throws 404 or 409 when a line can't be ordered;
   * the caller's transaction then undoes the lines taken before it.
   */
  async take(
    tx: Tx,
    restaurantId: number,
    lines: OrderLine[],
  ): Promise<TakenLine[]> {
    const isOpen = await tx.$count(
      restaurants,
      and(eq(restaurants.id, restaurantId), eq(restaurants.status, 'approved')),
    );
    if (!isOpen) throw new NotFoundException('Restaurant not found');

    // Locks the dishes until the transaction ends, so nobody else can take a
    // piece between our check and our update. Always in id order: two orders
    // that lock the same dishes in different orders would wait for each other.
    const rows = await tx
      .select()
      .from(dishes)
      .where(
        and(
          eq(dishes.restaurantId, restaurantId),
          inArray(
            dishes.id,
            lines.map((line) => line.dishId),
          ),
        ),
      )
      .orderBy(asc(dishes.id))
      .for('update');
    const dishById = new Map(rows.map((dish) => [dish.id, dish]));

    const taken: TakenLine[] = [];
    for (const line of lines) {
      const dish = dishById.get(line.dishId);
      if (!dish) throw new NotFoundException('Dish not found');
      if (!dish.isAvailable) {
        throw new ConflictException(`${dish.name} is not available`);
      }
      const tookStock = dish.quantity !== null;
      if (dish.quantity !== null) {
        if (dish.quantity < line.quantity) {
          throw new ConflictException(`Not enough left of ${dish.name}`);
        }
        await tx
          .update(dishes)
          .set({ quantity: sql`${dishes.quantity} - ${line.quantity}` })
          .where(eq(dishes.id, dish.id));
      }
      taken.push({
        ...line,
        name: dish.name,
        pricePaise: dish.pricePaise,
        tookStock,
      });
    }
    return taken;
  }

  /**
   * Returns what an order really took. Call it once per order. False when it
   * took nothing, so the menu is the same.
   */
  async giveBack(tx: Tx, orderId: number): Promise<boolean> {
    const lines = await tx
      .select({ dishId: dishes.id, quantity: orderItems.quantity })
      .from(orderItems)
      // Leaves out dishes that were deleted after they were ordered.
      .innerJoin(dishes, eq(dishes.id, orderItems.dishId))
      .where(and(eq(orderItems.orderId, orderId), orderItems.tookStock))
      // Locks every dish before changing the first one, in the same order as
      // take(). Otherwise an owner renaming a dish could wait for a dish we
      // changed, while we wait for theirs.
      .orderBy(asc(dishes.id))
      .for('update', { of: dishes });
    for (const { dishId, quantity } of lines) {
      await tx
        .update(dishes)
        // A dish without a limit stays that way: null plus 2 is null.
        .set({ quantity: sql`${dishes.quantity} + ${quantity}` })
        .where(eq(dishes.id, dishId));
    }
    return lines.length > 0;
  }
}
