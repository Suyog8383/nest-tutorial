import { orderStatus } from '../db/schema.js';
import { ORDER_ACTIONS } from './order-actions.js';

/** The arrows in the design, written out by hand. */
const ARROWS = [
  'pending_payment → paid',
  'pending_payment → cancelled',
  'paid → accepted',
  'paid → cancelled',
  'paid → rejected',
  'accepted → ready',
  'ready → picked_up',
  'picked_up → delivered',
];

describe('Order actions', () => {
  const statuses = orderStatus.enumValues;
  const isAllowed = (from: string, to: string) =>
    Object.values(ORDER_ACTIONS).some(
      (action) =>
        action.to === to && action.from.some((status) => status === from),
    );

  it('allows exactly the changes in the design', () => {
    const allowed = statuses.flatMap((from) =>
      statuses
        .filter((to) => isAllowed(from, to))
        .map((to) => `${from} → ${to}`),
    );

    expect(allowed.toSorted()).toEqual(ARROWS.toSorted());
  });

  it.each(['cancelled', 'rejected', 'delivered'])('never leaves %s', (from) => {
    expect(statuses.filter((to) => isAllowed(from, to))).toEqual([]);
  });

  it('returns stock exactly when the food will not be eaten', () => {
    const returning = Object.values(ORDER_ACTIONS)
      .filter((action) => action.givesBack)
      .map((action) => action.to);

    expect(new Set(returning)).toEqual(new Set(['cancelled', 'rejected']));
  });
});
