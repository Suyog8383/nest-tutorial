import type {
  OrderChangedMessage,
  OrderPeople,
} from '../orders/order-events.js';
import type { OrderStatus } from '../orders/orders.schemas.js';
import type { PushMessage } from './push.sender.js';

type OrderPush = {
  to: 'customer' | 'owner';
  title: (orderId: number) => string;
  body: (restaurant: string) => string;
};

/**
 * Every push about an order. A locked phone shows it to anybody, so it never
 * has an address or an amount.
 */
const ORDER_PUSHES: Partial<Record<OrderStatus, OrderPush>> = {
  paid: {
    to: 'owner',
    title: (id) => `New order #${id}`,
    body: (restaurant) => `It waits for your answer at ${restaurant}.`,
  },
  accepted: {
    to: 'customer',
    title: (id) => `Order #${id} is accepted`,
    body: (restaurant) => `${restaurant} is preparing your food.`,
  },
  rejected: {
    to: 'customer',
    title: (id) => `Order #${id} was rejected`,
    body: (restaurant) => `${restaurant} can't take your order.`,
  },
  cancelled: {
    to: 'customer',
    title: (id) => `Order #${id} was cancelled`,
    body: (restaurant) => `Your order at ${restaurant} waited too long.`,
  },
  picked_up: {
    to: 'customer',
    title: (id) => `Order #${id} is on its way`,
    body: (restaurant) => `The driver has your food from ${restaurant}.`,
  },
  delivered: {
    to: 'customer',
    title: (id) => `Order #${id} is delivered`,
    body: (restaurant) => `Enjoy your food from ${restaurant}!`,
  },
};

/** Customers who cancel know it already. */
export const needsPush = ({ action, status }: OrderChangedMessage) =>
  action !== 'cancel' && status in ORDER_PUSHES;

/** Who hears that an order has this status. Null: nobody. */
export function receiverOf(
  status: OrderStatus,
  { customerId, ownerId }: Pick<OrderPeople, 'customerId' | 'ownerId'>,
): number | null {
  const push = ORDER_PUSHES[status];
  if (!push) return null;
  return push.to === 'owner' ? ownerId : customerId;
}

export function messageFor(
  status: OrderStatus,
  orderId: number,
  restaurant: string,
): PushMessage | null {
  const push = ORDER_PUSHES[status];
  if (!push) return null;
  return {
    title: push.title(orderId),
    body: push.body(restaurant),
    data: { orderId: String(orderId), status },
  };
}
