import { Injectable, Logger } from '@nestjs/common';
import type { OrderAction } from './order-actions.js';
import { OrdersRepository } from './orders.repository.js';
import { OrdersService } from './orders.service.js';

const MINUTE_MS = 60_000;
const UNPAID_MINUTES = 15;
const UNANSWERED_MINUTES = 10;
const UNCLAIMED_MINUTES = 30;
const BATCH = 100;

/** Looks after orders that waited too long. Safe to run twice at the same moment. */
@Injectable()
export class LateOrdersService {
  private readonly logger = new Logger(LateOrdersService.name);

  constructor(
    private readonly orders: OrdersService,
    private readonly repository: OrdersRepository,
  ) {}

  /** Cancels orders that nobody paid for in 15 minutes. Returns how many. */
  cancelUnpaid(now = new Date()): Promise<number> {
    return this.endAll('expire', UNPAID_MINUTES, now);
  }

  /**
   * Cancels and refunds orders that the restaurant didn't answer in 10 minutes
   * after the payment. Returns how many.
   */
  cancelUnanswered(now = new Date()): Promise<number> {
    return this.endAll('giveUp', UNANSWERED_MINUTES, now);
  }

  /**
   * Tells the admins about orders that are ready for 30 minutes without a
   * driver. The orders stay ready. Returns how many.
   */
  reportUnclaimed(now = new Date()): Promise<number> {
    const before = minutesBefore(now, UNCLAIMED_MINUTES);
    return this.forEach(
      'no driver',
      (after) => this.repository.listUnclaimed(before, after, BATCH),
      (id) => this.orders.reportUnclaimed(id, before),
    );
  }

  private endAll(
    action: OrderAction,
    minutes: number,
    now: Date,
  ): Promise<number> {
    const before = minutesBefore(now, minutes);
    return this.forEach(
      action,
      (after) => this.repository.listLate(action, before, after, BATCH),
      (id) => this.orders.performIfLate(action, id, before),
    );
  }

  /** One batch after the other. Returns how many orders were handled. */
  private async forEach(
    name: string,
    list: (after: number) => Promise<number[]>,
    handle: (id: number) => Promise<boolean>,
  ): Promise<number> {
    let count = 0;
    let after = 0;
    let ids: number[];
    do {
      ids = await list(after);
      for (const id of ids) {
        try {
          if (await handle(id)) count++;
        } catch (error) {
          // The next run tries it again.
          this.logger.error(
            `${name} failed for order ${id}`,
            error instanceof Error ? error.stack : error,
          );
        }
        // Also after an error, or one broken order would come back forever.
        after = id;
      }
    } while (ids.length === BATCH);
    if (count > 0) this.logger.log(`${name}: ${count} orders`);
    return count;
  }
}

// tz-safe: only elapsed time, from UTC milliseconds to timestamptz columns
const minutesBefore = (now: Date, minutes: number) =>
  new Date(now.getTime() - minutes * MINUTE_MS);
