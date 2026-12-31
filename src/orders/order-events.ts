import type { OrderAction } from './order-actions.js';
import type { OrderStatus } from './orders.schemas.js';

/**
 * Saved in the outbox with every change of an order. Other modules listen to
 * it, so the orders module doesn't need to know them.
 */
export const ORDER_CHANGED = 'order.changed';

/** A hint that something changed. `GET /orders/:id` has the full answer. */
export type OrderChanged = {
  orderId: number;
  status: OrderStatus;
  /** ISO 8601, UTC. Updates can arrive in the wrong order: the newest counts. */
  changedAt: string;
};

export type OrderChangedMessage = OrderChanged & { action: OrderAction };

/** Who has something to do with an order. */
export type OrderPeople = {
  customerId: number;
  ownerId: number;
  driverId: number | null;
};
