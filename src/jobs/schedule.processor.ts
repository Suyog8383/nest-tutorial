import {
  InjectQueue,
  OnWorkerEvent,
  Processor,
  WorkerHost,
} from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { LateOrdersService } from '../orders/late-orders.service.js';
import { RefundsService } from '../payments/refunds.service.js';
import { CleanupService } from './cleanup.service.js';

export const SCHEDULE_QUEUE = 'schedule';

/** Which job runs when, as cron patterns in UTC. */
// tz-safe: the scheduler is given tz UTC, and no job depends on a local hour
const SCHEDULE = {
  'late-orders': '* * * * *',
  'failed-refunds': '0 * * * *',
  cleanup: '30 * * * *',
};
type JobName = keyof typeof SCHEDULE;

/**
 * Runs the repeating jobs. Every instance of the app has this worker, but Redis
 * gives each job to only one of them.
 */
@Processor(SCHEDULE_QUEUE)
export class ScheduleProcessor extends WorkerHost {
  private readonly logger = new Logger(ScheduleProcessor.name);

  constructor(
    @InjectQueue(SCHEDULE_QUEUE) private readonly queue: Queue,
    private readonly lateOrders: LateOrdersService,
    private readonly refunds: RefundsService,
    private readonly cleanup: CleanupService,
  ) {
    super();
  }

  async process({ name }: Job<unknown, void, JobName>): Promise<void> {
    switch (name) {
      case 'late-orders':
        await this.lateOrders.cancelUnpaid();
        await this.lateOrders.cancelUnanswered();
        await this.lateOrders.reportUnclaimed();
        return;
      case 'failed-refunds':
        await this.refunds.reportFailed();
        return;
      case 'cleanup':
        await this.cleanup.run();
        return;
      default:
        // From an older or newer version of the app.
        throw new Error(`Unknown job: ${String(name satisfies never)}`);
    }
  }

  /**
   * Saves the schedule in Redis when the worker is connected, so the app also
   * starts while Redis is down. Doing it again changes nothing.
   */
  @OnWorkerEvent('ready')
  async saveSchedule(): Promise<void> {
    try {
      for (const [name, pattern] of Object.entries(SCHEDULE)) {
        await this.queue.upsertJobScheduler(
          name,
          { pattern, tz: 'UTC' },
          // Finished jobs are only useful for a look at the last ones.
          { name, opts: { removeOnComplete: 100, removeOnFail: 100 } },
        );
      }
    } catch (error) {
      this.logger.error("The schedule wasn't saved", error);
    }
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    this.logger.error(`Job ${job?.name} failed`, error.stack);
  }
}
