import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { Outbox } from '@nestjs/outbox';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Page } from '../common/page.js';
import type { Tx } from '../db/transaction.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { RefundsService } from '../payments/refunds.service.js';
import { MenuCache } from '../restaurants/menu-cache.js';
import { RestaurantsService } from '../restaurants/restaurants.service.js';
import { StockService } from '../restaurants/stock.service.js';
import { ORDER_ACTIONS } from './order-actions.js';
import type { OrderAction, OrderScope } from './order-actions.js';
import { ORDER_CHANGED } from './order-events.js';
import type { OrderChangedMessage, OrderPeople } from './order-events.js';
import { OrdersRepository } from './orders.repository.js';
import { restaurantOrderSchema } from './orders.schemas.js';
import type {
  AdminOrder,
  ListAllOrders,
  ListRestaurantOrders,
  Order,
  PlaceOrder,
  RestaurantOrder,
} from './orders.schemas.js';

@Injectable()
export class OrdersService {
  constructor(
    @InjectDrizzle() private readonly db: NodePgDatabase,
    private readonly orders: OrdersRepository,
    private readonly stock: StockService,
    private readonly restaurants: RestaurantsService,
    private readonly refunds: RefundsService,
    private readonly menus: MenuCache,
    private readonly notifications: NotificationsService,
    private readonly outbox: Outbox<Tx>,
  ) {}

  /**
   * All or nothing: any error undoes the taken stock and the order. That
   * includes reading the order back. After an error the customer tries again
   * with the same key, so an order that stayed would become a second one.
   */
  async place(
    customerId: number,
    { restaurantId, items, deliveryAddress }: PlaceOrder,
  ): Promise<Order> {
    const { order, tookStock } = await this.db.transaction(async (tx) => {
      const lines = await this.stock.take(tx, restaurantId, items);
      const totalPaise = lines.reduce(
        (sum, line) => sum + line.pricePaise * line.quantity,
        0,
      );
      const id = await this.orders.create(
        tx,
        { customerId, restaurantId, deliveryAddress, totalPaise },
        lines,
      );
      return {
        order: await this.get(id, { by: 'customer', userId: customerId }, tx),
        tookStock: lines.some((line) => line.tookStock),
      };
    });
    // After the commit. Before it, another request could still read the old
    // number and save it again.
    if (tookStock) await this.menus.forget(restaurantId);
    return order;
  }

  /**
   * Moves an order to its next status. 404 when the order is outside the
   * scope, 409 when its status doesn't allow the action.
   */
  async perform(
    action: OrderAction,
    id: number,
    scope: OrderScope,
  ): Promise<Order> {
    const isChanged = await this.change(action, id, scope);
    const order = await this.get(id, scope);
    if (!isChanged) {
      const status = order.status.replace('_', ' ');
      throw new ConflictException(
        `This can't be done while the order is ${status}`,
      );
    }
    return order;
  }

  /**
   * The same for a scheduled job: only when the order still waits since
   * `before`. False when someone was faster, which is fine.
   */
  performIfLate(
    action: OrderAction,
    id: number,
    before: Date,
  ): Promise<boolean> {
    return this.change(action, id, { by: 'clock', before });
  }

  /** Tells the admins that no driver takes this order, but only once. */
  reportUnclaimed(id: number, before: Date): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const isMarked = await this.orders.markDriverAlert(tx, id, before);
      if (isMarked) {
        await this.notifications.email(tx, { kind: 'no-driver', orderId: id });
      }
      return isMarked;
    });
  }

  /** The new status, refund, dishes and messages: all of it, or nothing. */
  private async change(
    action: OrderAction,
    id: number,
    scope: OrderScope,
  ): Promise<boolean> {
    const { by, from, to, givesBack } = ORDER_ACTIONS[action];
    if (scope.by !== by) {
      throw new Error(`${action} is for ${by}, not ${scope.by}`);
    }

    let isMenuChanged = false;
    const changed = await this.db.transaction(async (tx) => {
      const order = await this.orders.changeStatus(tx, id, scope, from, to);
      if (order && givesBack) {
        await this.refunds.refundOrder(tx, id);
        isMenuChanged = await this.stock.giveBack(tx, id);
      }
      if (order) await this.tell(tx, action, id, order.changedAt);
      return order;
    });
    if (changed && isMenuChanged) await this.menus.forget(changed.restaurantId);
    return changed !== null;
  }

  /**
   * Marks an unpaid order paid, in the transaction that saves the payment.
   * False when this payment can't pay for it: the order isn't waiting for a
   * payment any more, or the amount isn't its total.
   */
  async markPaid(tx: Tx, id: number, amountPaise: number): Promise<boolean> {
    const { from, to } = ORDER_ACTIONS.markPaid;
    const scope: OrderScope = { by: 'provider', amountPaise };
    const changed = await this.orders.changeStatus(tx, id, scope, from, to);
    if (changed) await this.tell(tx, 'markPaid', id, changed.changedAt);
    return changed !== null;
  }

  /** Saves the messages about a change. They are sent after the commit. */
  private async tell(
    tx: Tx,
    action: OrderAction,
    orderId: number,
    changedAt: Date,
  ): Promise<void> {
    const { to: status, email } = ORDER_ACTIONS[action];
    await this.outbox.add<OrderChangedMessage>(tx, {
      topic: ORDER_CHANGED,
      payload: { orderId, status, changedAt: changedAt.toISOString(), action },
    });
    if (email) await this.notifications.email(tx, { kind: email, orderId });
  }

  findPeople(id: number): Promise<OrderPeople | null> {
    return this.orders.findPeople(id);
  }

  exists(tx: Tx, id: number): Promise<boolean> {
    return this.orders.exists(tx, id);
  }

  async listForRestaurant(
    ownerId: number,
    restaurantId: number,
    query: ListRestaurantOrders,
  ): Promise<Page<RestaurantOrder>> {
    await this.restaurants.assertOwned(ownerId, restaurantId);
    const page = await this.orders.listForRestaurant(restaurantId, query);
    return { ...page, items: page.items.map(forRestaurant) };
  }

  async performForRestaurant(
    action: 'accept' | 'reject' | 'markReady',
    ownerId: number,
    restaurantId: number,
    orderId: number,
  ): Promise<RestaurantOrder> {
    return forRestaurant(
      await this.perform(action, orderId, {
        by: 'owner',
        userId: ownerId,
        restaurantId,
      }),
    );
  }

  /** Newest first. */
  list(scope: OrderScope, query: ListAllOrders): Promise<Page<Order>> {
    return this.orders.list(scope, query);
  }

  listForAdmin(query: ListAllOrders): Promise<Page<AdminOrder>> {
    return this.orders.listForAdmin(query);
  }

  /** 404 when the order is missing or outside the scope. */
  async get(id: number, scope: OrderScope, tx?: Tx): Promise<Order> {
    const order = await this.orders.findOne(id, scope, tx);
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }
}

/** Keeps only the fields in the schema, so the address is left out. */
const forRestaurant = (order: Order): RestaurantOrder =>
  restaurantOrderSchema.parse(order);
