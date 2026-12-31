import {
  InjectQueue,
  OnWorkerEvent,
  Processor,
  WorkerHost,
} from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { NotificationsService } from '../notifications/notifications.service.js';
import { LateOrdersService } from '../orders/late-orders.service.js';
import { RefundsService } from '../payments/refunds.service.js';
import { logOnce } from '../redis/log-once.js';
import { CleanupService } from './cleanup.service.js';

export const SCHEDULE_QUEUE = 'schedule';

/** Which job runs when, as cron patterns in UTC. */
// tz-safe: the scheduler is given tz UTC, and no job depends on a local hour
const SCHEDULE = {
  'late-orders': '* * * * *',
  'failed-refunds': '0 * * * *',
  'given-up-emails': '15 * * * *',
  cleanup: '30 * * * *',
};
type JobName = keyof typeof SCHEDULE;
const JOB_NAMES = Object.keys(SCHEDULE) as JobName[];
const CHECK_MS = 60_000;

/**
 * Runs the repeating jobs. Every instance of the app has this worker, but Redis
 * gives each job to only one of them.
 */
@Processor(SCHEDULE_QUEUE)
export class ScheduleProcessor extends WorkerHost implements OnModuleDestroy {
  private readonly logger = new Logger(ScheduleProcessor.name);
  private readonly warnOnce = logOnce(this.logger);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    @InjectQueue(SCHEDULE_QUEUE) private readonly queue: Queue,
    private readonly lateOrders: LateOrdersService,
    private readonly refunds: RefundsService,
    private readonly notifications: NotificationsService,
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
      case 'given-up-emails':
        await this.notifications.retryGivenUp();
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
    this.timer ??= setInterval(
      () => void this.restoreSchedule(),
      CHECK_MS,
    ).unref();
    try {
      for (const name of JOB_NAMES) await this.save(name);
    } catch (error) {
      this.logger.error("The schedule wasn't saved", error);
    }
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /**
   * The schedule is only in Redis. If Redis loses its data, `ready` doesn't
   * come again, and without this no job would run until the app restarts.
   */
  private async restoreSchedule(): Promise<void> {
    try {
      for (const name of JOB_NAMES) {
        if (await this.queue.getJobScheduler(name)) continue;
        this.logger.warn(`Redis lost the schedule of ${name}, saving it again`);
        await this.save(name);
      }
    } catch (error) {
      // Redis is down. The next check tries again.
      this.warnOnce(error as Error);
    }
  }

  private async save(name: JobName): Promise<void> {
    await this.queue.upsertJobScheduler(
      name,
      { pattern: SCHEDULE[name], tz: 'UTC' },
      // Finished jobs are only useful for a look at the last ones.
      { name, opts: { removeOnComplete: 100, removeOnFail: 100 } },
    );
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    this.logger.error(`Job ${job?.name} failed`, error.stack);
  }
}
