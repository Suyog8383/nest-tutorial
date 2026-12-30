import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, inArray, lt } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { toPage } from '../common/page.js';
import type { Page, PageQuery } from '../common/page.js';
import { orderItems, orders, restaurants } from '../db/schema.js';
import type { Tx } from '../db/transaction.js';
import type { TakenLine } from '../restaurants/stock.service.js';
import type { Order } from './orders.schemas.js';

type NewOrder = {
  customerId: number;
  restaurantId: number;
  deliveryAddress: string;
  totalPaise: number;
};

@Injectable()
export class OrdersRepository {
  constructor(@InjectDrizzle() private readonly db: NodePgDatabase) {}

  /** Saves the order and its items, and returns the order's id. */
  async create(tx: Tx, order: NewOrder, lines: TakenLine[]): Promise<number> {
    const [{ id }] = await tx
      .insert(orders)
      .values(order)
      .returning({ id: orders.id });
    await tx
      .insert(orderItems)
      .values(lines.map((line) => ({ ...line, orderId: id })));
    return id;
  }

  /** Null when the order is missing or somebody else's. */
  async findForCustomer(customerId: number, id: number): Promise<Order | null> {
    const [order] = await this.find(
      and(eq(orders.id, id), eq(orders.customerId, customerId)),
      1,
    );
    return order ?? null;
  }

  async listForCustomer(
    customerId: number,
    { after, limit }: PageQuery,
  ): Promise<Page<Order>> {
    const rows = await this.find(
      and(
        eq(orders.customerId, customerId),
        // Newest first, so the next page has smaller ids.
        after ? lt(orders.id, after) : undefined,
      ),
      limit + 1,
    );
    return toPage(rows, limit);
  }

  /** Newest first. Two queries, however many orders there are. */
  private async find(
    condition: SQL | undefined,
    limit: number,
  ): Promise<Order[]> {
    const rows = await this.db
      .select({
        id: orders.id,
        restaurant: { id: restaurants.id, name: restaurants.name },
        status: orders.status,
        totalPaise: orders.totalPaise,
        deliveryAddress: orders.deliveryAddress,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
      .where(condition)
      .orderBy(desc(orders.id))
      .limit(limit);
    if (rows.length === 0) return [];

    const items = await this.db
      .select()
      .from(orderItems)
      .where(
        inArray(
          orderItems.orderId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(asc(orderItems.id));

    return rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
      items: items
        .filter((item) => item.orderId === row.id)
        .map(({ dishId, name, pricePaise, quantity }) => ({
          dishId,
          name,
          pricePaise,
          quantity,
        })),
    }));
  }
}
