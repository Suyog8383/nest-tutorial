import { Injectable, Logger } from '@nestjs/common';
import type { OrderAction } from './order-actions.js';
import { OrdersRepository } from './orders.repository.js';
import { OrdersService } from './orders.service.js';

const MINUTE_MS = 60_000;
const UNPAID_MINUTES = 15;
const UNANSWERED_MINUTES = 10;
const BATCH = 100;

/** Ends orders that waited too long. Safe to run twice at the same moment. */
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

  private async endAll(
    action: OrderAction,
    minutes: number,
    now: Date,
  ): Promise<number> {
    const before = new Date(now.getTime() - minutes * MINUTE_MS);
    let count = 0;
    let after = 0;
    let ids: number[];
    do {
      ids = await this.repository.listLate(action, before, after, BATCH);
      for (const id of ids) {
        if (await this.end(action, id, before)) count++;
        // Also after an error, or one broken order would come back forever.
        after = id;
      }
    } while (ids.length === BATCH);
    if (count > 0) this.logger.log(`${action}: ended ${count} orders`);
    return count;
  }

  private async end(
    action: OrderAction,
    id: number,
    before: Date,
  ): Promise<boolean> {
    try {
      return await this.orders.performIfLate(action, id, before);
    } catch (error) {
      // The next run tries it again.
      this.logger.error(
        `${action} failed for order ${id}`,
        error instanceof Error ? error.stack : error,
      );
      return false;
    }
  }
}
