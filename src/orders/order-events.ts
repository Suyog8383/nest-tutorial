import type { OrderStatus } from './orders.schemas.js';

export const ORDER_CHANGED = 'order.changed';

/** A hint that something changed. `GET /orders/:id` has the full answer. */
export type OrderChanged = {
  orderId: number;
  status: OrderStatus;
  /** ISO 8601, UTC. Lets a client ignore an update that arrives too late. */
  changedAt: string;
};
