import { setTimeout as sleep } from 'node:timers/promises';
import { Logger, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker } from 'bullmq';
import type { Env } from '../config/env.js';
import { logOnce } from './log-once.js';

/**
 * Closing politely waits for Redis to answer, forever if it doesn't. So ask
 * first, and drop the connection when there is no answer.
 */
async function isAnswering(queue: Queue | Worker): Promise<boolean> {
  const ask = async () => {
    const client = await queue.getBackend().client;
    await client.info();
    return true;
  };
  return Promise.race([
    ask().catch(() => false),
    sleep(500, false, { ref: false }),
  ]);
}

class AppQueue extends Queue {
  private answer: Promise<boolean> | undefined;

  constructor(...args: ConstructorParameters<typeof Queue>) {
    super(...args);
    this.on('error', logOnce(new Logger(`Queue ${this.name}`)));
  }

  /**
   * Nest closes one queue after the other, but runs this for all of them first.
   * So they all ask at once, and more queues don't make stopping slower.
   */
  beforeApplicationShutdown(): void {
    this.answer = isAnswering(this);
  }

  override async close(): Promise<void> {
    if (await (this.answer ?? isAnswering(this))) return super.close();
    await this.getBackend().close(true);
  }
}

/** Finishes its running job before it stops. */
class AppWorker extends Worker {
  constructor(...args: ConstructorParameters<typeof Worker>) {
    super(...args);
    this.on('error', logOnce(new Logger(`Worker ${this.name}`)));
  }

  override async close(force = false): Promise<void> {
    // Without Redis, a running job can't be marked as done. It runs again.
    await super.close(force || !(await isAnswering(this)));
  }
}

// registerQueue() reads this, so a module with a queue imports this file first.
BullModule.queueClass = AppQueue;
BullModule.workerClass = AppWorker;

/** Connects queues to Redis. JobsModule starts the workers. */
@Module({
  imports: [
    BullModule.forRootAsync({
      extraOptions: { manualRegistration: true },
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        connection: { url: config.get('REDIS_URL', { infer: true }) },
      }),
    }),
  ],
})
export class QueuesModule {}
