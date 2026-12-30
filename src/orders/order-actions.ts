import type { OrderStatus } from './orders.schemas.js';

export type OrderAction =
  | 'markPaid'
  | 'cancel'
  | 'accept'
  | 'reject'
  | 'markReady'
  | 'pickUp'
  | 'deliver';

/** Who is asking, and so which orders they can reach. */
export type OrderScope =
  | { by: 'customer'; userId: number }
  | { by: 'owner'; userId: number; restaurantId: number }
  | { by: 'driver'; userId: number }
  /** Reaches an order only with a payment of exactly its total. */
  | { by: 'provider'; amountPaise: number }
  | { by: 'admin' };

type Rule = {
  by: OrderScope['by'];
  from: OrderStatus[];
  to: OrderStatus;
  returnsStock: boolean;
};

/** Every allowed status change. A change that isn't here can't happen. */
export const ORDER_ACTIONS: Record<OrderAction, Rule> = {
  markPaid: {
    by: 'provider',
    from: ['pending_payment'],
    to: 'paid',
    returnsStock: false,
  },
  cancel: {
    by: 'customer',
    from: ['pending_payment', 'paid'],
    to: 'cancelled',
    returnsStock: true,
  },
  accept: { by: 'owner', from: ['paid'], to: 'accepted', returnsStock: false },
  reject: { by: 'owner', from: ['paid'], to: 'rejected', returnsStock: true },
  markReady: {
    by: 'owner',
    from: ['accepted'],
    to: 'ready',
    returnsStock: false,
  },
  pickUp: {
    by: 'driver',
    from: ['ready'],
    to: 'picked_up',
    returnsStock: false,
  },
  deliver: {
    by: 'driver',
    from: ['picked_up'],
    to: 'delivered',
    returnsStock: false,
  },
};
