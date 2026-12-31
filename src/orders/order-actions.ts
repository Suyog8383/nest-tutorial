import type { OrderEmail } from '../notifications/email-job.js';
import type { OrderStatus } from './orders.schemas.js';

export type OrderAction =
  | 'markPaid'
  | 'cancel'
  | 'expire'
  | 'giveUp'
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
  /** A scheduled job. Reaches orders that got their status at or before this. */
  | { by: 'clock'; before: Date };

type Rule = {
  by: OrderScope['by'];
  from: OrderStatus[];
  to: OrderStatus;
  /** Returns the dishes to the menu and the money to the customer. */
  givesBack: boolean;
  /** What the customer gets in their inbox. */
  email?: OrderEmail;
};

/** Every allowed status change. A change that isn't here can't happen. */
export const ORDER_ACTIONS: Record<OrderAction, Rule> = {
  markPaid: {
    by: 'provider',
    from: ['pending_payment'],
    to: 'paid',
    givesBack: false,
    email: 'order-paid',
  },
  cancel: {
    by: 'customer',
    from: ['pending_payment', 'paid'],
    to: 'cancelled',
    givesBack: true,
  },
  /** Nobody paid in time. */
  expire: {
    by: 'clock',
    from: ['pending_payment'],
    to: 'cancelled',
    givesBack: true,
    email: 'order-expired',
  },
  /** The restaurant didn't answer in time. */
  giveUp: {
    by: 'clock',
    from: ['paid'],
    to: 'cancelled',
    givesBack: true,
    email: 'order-unanswered',
  },
  accept: { by: 'owner', from: ['paid'], to: 'accepted', givesBack: false },
  reject: {
    by: 'owner',
    from: ['paid'],
    to: 'rejected',
    givesBack: true,
    email: 'order-rejected',
  },
  markReady: {
    by: 'owner',
    from: ['accepted'],
    to: 'ready',
    givesBack: false,
  },
  pickUp: {
    by: 'driver',
    from: ['ready'],
    to: 'picked_up',
    givesBack: false,
  },
  deliver: {
    by: 'driver',
    from: ['picked_up'],
    to: 'delivered',
    givesBack: false,
  },
};
