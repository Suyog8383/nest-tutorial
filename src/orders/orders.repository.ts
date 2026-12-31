import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  sql,
} from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { toPage } from '../common/page.js';
import type { Page } from '../common/page.js';
import { orderItems, orders, restaurants } from '../db/schema.js';
import type { Tx } from '../db/transaction.js';
import type { TakenLine } from '../restaurants/stock.service.js';
import { ORDER_ACTIONS } from './order-actions.js';
import type { OrderAction, OrderScope } from './order-actions.js';
import type { OrderPeople } from './order-events.js';
import { orderSchema } from './orders.schemas.js';
import type {
  AdminOrder,
  ListAllOrders,
  ListRestaurantOrders,
  Order,
  OrderStatus,
} from './orders.schemas.js';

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

  /**
   * Checks the status and changes it in one statement, so of two requests at
   * the same moment only one succeeds. Returns the order's restaurant, or null
   * when nothing changed.
   */
  async changeStatus(
    tx: Tx,
    id: number,
    scope: OrderScope,
    from: OrderStatus[],
    to: OrderStatus,
  ): Promise<{ restaurantId: number; changedAt: Date } | null> {
    const [changed] = await tx
      .update(orders)
      .set({ status: to, statusChangedAt: sql`now()` })
      .where(
        and(
          eq(orders.id, id),
          this.inScope(scope),
          inArray(orders.status, from),
        ),
      )
      .returning({
        restaurantId: orders.restaurantId,
        changedAt: orders.statusChangedAt,
      });
    return changed ?? null;
  }

  /** Ids of orders that wait for this action since `before`, in id order. */
  async listLate(
    action: OrderAction,
    before: Date,
    after: number,
    limit: number,
  ): Promise<number[]> {
    const rows = await this.db
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          inArray(orders.status, ORDER_ACTIONS[action].from),
          this.inScope({ by: 'clock', before }),
          gt(orders.id, after),
        ),
      )
      .orderBy(asc(orders.id))
      .limit(limit);
    return rows.map(({ id }) => id);
  }

  /** Orders without a driver since `before` that admins don't know about. */
  async listUnclaimed(
    before: Date,
    after: number,
    limit: number,
  ): Promise<number[]> {
    const rows = await this.db
      .select({ id: orders.id })
      .from(orders)
      .where(and(this.isUnclaimed(before), gt(orders.id, after)))
      .orderBy(asc(orders.id))
      .limit(limit);
    return rows.map(({ id }) => id);
  }

  /** False when another run was faster, or a driver came. */
  async markDriverAlert(tx: Tx, id: number, before: Date): Promise<boolean> {
    const marked = await tx
      .update(orders)
      .set({ driverAlertAt: sql`now()` })
      .where(and(eq(orders.id, id), this.isUnclaimed(before)))
      .returning({ id: orders.id });
    return marked.length > 0;
  }

  private isUnclaimed(before: Date): SQL | undefined {
    return and(
      eq(orders.status, 'ready'),
      isNull(orders.driverId),
      isNull(orders.driverAlertAt),
      lte(orders.statusChangedAt, before),
    );
  }

  async findPeople(id: number): Promise<OrderPeople | null> {
    const [people] = await this.db
      .select({
        customerId: orders.customerId,
        ownerId: restaurants.ownerId,
        driverId: orders.driverId,
      })
      .from(orders)
      .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
      .where(eq(orders.id, id));
    return people ?? null;
  }

  async exists(tx: Tx, id: number): Promise<boolean> {
    const rows = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.id, id));
    return rows.length > 0;
  }

  /**
   * Null when the order is missing or outside the scope. Pass the open
   * transaction to see what it changed.
   */
  async findOne(
    id: number,
    scope: OrderScope,
    db: NodePgDatabase | Tx = this.db,
  ): Promise<Order | null> {
    const [order] = await this.find(
      and(eq(orders.id, id), this.inScope(scope)),
      desc(orders.id),
      1,
      db,
    );
    return order ? withoutPeople(order) : null;
  }

  /** The orders inside the scope, newest first. */
  async list(scope: OrderScope, query: ListAllOrders): Promise<Page<Order>> {
    const page = await this.newestFirst(this.inScope(scope), query);
    return { ...page, items: page.items.map(withoutPeople) };
  }

  /** Everybody's orders, newest first. */
  listForAdmin(query: ListAllOrders): Promise<Page<AdminOrder>> {
    return this.newestFirst(undefined, query);
  }

  private async newestFirst(
    condition: SQL | undefined,
    { status, after, limit }: ListAllOrders,
  ): Promise<Page<AdminOrder>> {
    const rows = await this.find(
      and(
        condition,
        status ? eq(orders.status, status) : undefined,
        // Newest first, so the next page has smaller ids.
        after ? lt(orders.id, after) : undefined,
      ),
      desc(orders.id),
      limit + 1,
    );
    return toPage(rows, limit);
  }

  /** Oldest first: whoever waits longest is served first. */
  async listForRestaurant(
    restaurantId: number,
    { status, after, limit }: ListRestaurantOrders,
  ): Promise<Page<Order>> {
    const rows = await this.find(
      and(
        eq(orders.restaurantId, restaurantId),
        eq(orders.status, status),
        after ? gt(orders.id, after) : undefined,
      ),
      asc(orders.id),
      limit + 1,
    );
    return toPage(rows.map(withoutPeople), limit);
  }

  /** The orders this person can reach. */
  private inScope(scope: OrderScope): SQL {
    switch (scope.by) {
      case 'customer':
        return eq(orders.customerId, scope.userId);
      case 'owner':
        return inArray(
          orders.restaurantId,
          this.db
            .select({ id: restaurants.id })
            .from(restaurants)
            .where(
              and(
                eq(restaurants.id, scope.restaurantId),
                eq(restaurants.ownerId, scope.userId),
              ),
            ),
        );
      case 'driver':
        return eq(orders.driverId, scope.userId);
      case 'provider':
        return eq(orders.totalPaise, scope.amountPaise);
      case 'clock':
        return lte(orders.statusChangedAt, scope.before);
    }
  }

  /** Two queries, however many orders there are. */
  private async find(
    condition: SQL | undefined,
    order: SQL,
    limit: number,
    db: NodePgDatabase | Tx = this.db,
  ): Promise<AdminOrder[]> {
    const rows = await db
      .select({
        id: orders.id,
        customerId: orders.customerId,
        driverId: orders.driverId,
        restaurant: {
          id: restaurants.id,
          name: restaurants.name,
          city: restaurants.city,
        },
        status: orders.status,
        totalPaise: orders.totalPaise,
        deliveryAddress: orders.deliveryAddress,
        createdAt: orders.createdAt,
        statusChangedAt: orders.statusChangedAt,
      })
      .from(orders)
      .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
      .where(condition)
      .orderBy(order)
      .limit(limit);
    if (rows.length === 0) return [];

    const items = await db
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
      statusChangedAt: row.statusChangedAt.toISOString(),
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

/** Leaves out what only an admin sees. */
const withoutPeople = (order: AdminOrder): Order => orderSchema.parse(order);
