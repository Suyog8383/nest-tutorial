import type { OrderStatus } from '../orders/orders.schemas.js';

export const PUSH_QUEUE = 'push';

/** One device each, so a retry doesn't reach the others again. No token. */
export type PushJob = {
  deviceId: number;
  orderId: number;
  status: OrderStatus;
};

const MAX_AGE_MS = 10 * 60_000;

/** Old news on a phone confuses more than it helps. */
export const isTooLate = (changedAt: Date) =>
  // tz-safe: only elapsed time, between two UTC instants
  Date.now() - changedAt.getTime() > MAX_AGE_MS;
