import { connect, createServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import type { Queue } from 'bullmq';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { SCHEDULE_QUEUE } from '../src/jobs/schedule.processor.js';
import { CleanupService } from '../src/jobs/cleanup.service.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import { RefundsService } from '../src/payments/refunds.service.js';
import { LateOrdersService } from '../src/orders/late-orders.service.js';
import { appWithSettings } from './support/app.js';
import { openTestDb, resetDb } from './support/db.js';
import { emptyRedis } from './support/redis.js';

describe('Scheduled jobs', () => {
  const db = openTestDb();
  const apps: INestApplication<App>[] = [];

  beforeEach(() => resetDb(db));
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });
  afterAll(() => db.$client.end());

  /** The real app, with its worker. */
  const start = async (settings: Record<string, string> = {}) => {
    const app = await appWithSettings({ JOBS: 'on', ...settings });
    apps.push(app);
    return app;
  };
  const queueOf = (app: INestApplication) =>
    app.get<Queue>(getQueueToken(SCHEDULE_QUEUE));
  /** Counts the runs in one app, without doing the work. */
  const countRuns = (app: INestApplication) =>
    vi.spyOn(app.get(LateOrdersService), 'cancelUnpaid').mockResolvedValue(0);
  const workersReady = (queue: Queue, count: number) =>
    vi.waitFor(async () => {
      expect(await queue.getWorkersCount()).toBe(count);
      expect(await queue.getJobSchedulersCount()).toBe(4);
    });

  it('has every job in its schedule', async () => {
    const queue = queueOf(await start());
    await workersReady(queue, 1);

    const jobs = await queue.getJobSchedulers();
    expect(
      Object.fromEntries(jobs.map(({ key, pattern }) => [key, pattern])),
    ).toEqual({
      'late-orders': '* * * * *',
      'failed-refunds': '0 * * * *',
      'given-up-emails': '15 * * * *',
      cleanup: '30 * * * *',
    });
  });

  it('runs everything that belongs to a job', async () => {
    const app = await start();
    const lateOrders = app.get(LateOrdersService);
    const steps = [
      countRuns(app),
      vi.spyOn(lateOrders, 'cancelUnanswered').mockResolvedValue(0),
      vi.spyOn(lateOrders, 'reportUnclaimed').mockResolvedValue(0),
      vi.spyOn(app.get(RefundsService), 'reportFailed').mockResolvedValue(),
      vi.spyOn(app.get(CleanupService), 'run').mockResolvedValue(),
      vi
        .spyOn(app.get(NotificationsService), 'retryGivenUp')
        .mockResolvedValue(0),
    ];
    const queue = queueOf(app);
    await workersReady(queue, 1);

    for (const name of [
      'late-orders',
      'failed-refunds',
      'given-up-emails',
      'cleanup',
    ]) {
      await queue.add(name, {});
    }

    await vi.waitFor(() => {
      for (const step of steps) expect(step).toHaveBeenCalled();
    });
  });

  it('runs the job once for each tick when two instances of the app run', async () => {
    const runs = [await start(), await start()].map(countRuns);
    const queue = queueOf(apps[0]);
    await workersReady(queue, 2);

    // Another job may run at the start of an hour.
    const finished = async () =>
      (await queue.getCompleted()).filter(({ name }) => name === 'late-orders');
    // The same schedule, but every second: a test can't wait for minutes.
    await queue.upsertJobScheduler(
      'late-orders',
      { pattern: '* * * * * *' },
      { name: 'late-orders', opts: { removeOnComplete: 100 } },
    );
    await vi.waitFor(
      async () => expect((await finished()).length).toBeGreaterThan(2),
      { timeout: 4500 },
    );
    await queue.removeJobScheduler('late-orders');

    const jobs = await finished();
    const ticks = jobs.length;
    const total = runs.reduce((sum, run) => sum + run.mock.calls.length, 0);
    expect(total).toBe(ticks);
    // One tick is one job: never two for the same second.
    const seconds = jobs.map((job) =>
      Math.floor((job.timestamp + (job.opts.delay ?? 0)) / 1000),
    );
    expect(new Set(seconds).size).toBe(ticks);
  });

  it('keeps one schedule of each job after the app starts twice', async () => {
    await workersReady(queueOf(await start()), 1);
    await apps.pop()?.close();

    const queue = queueOf(await start());
    await workersReady(queue, 1);

    expect(await queue.getJobSchedulersCount()).toBe(4);
    expect(await queue.getDelayedCount()).toBe(4);
  });

  it('saves the schedule again when Redis lost its data', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const queue = queueOf(await start());
      await workersReady(queue, 1);

      await emptyRedis();
      expect(await queue.getJobSchedulersCount()).toBe(0);
      vi.advanceTimersByTime(60_000);

      await workersReady(queue, 1);
      expect(await queue.getDelayedCount()).toBe(4);
    } finally {
      await apps.pop()?.close();
      vi.useRealTimers();
    }
  });

  it('leaves a complete schedule alone', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const queue = queueOf(await start());
      await workersReady(queue, 1);
      const save = vi.spyOn(queue, 'upsertJobScheduler');
      const look = vi.spyOn(queue, 'getJobScheduler');

      vi.advanceTimersByTime(60_000);

      await vi.waitFor(() => expect(look).toHaveBeenCalledTimes(4));
      expect(save).not.toHaveBeenCalled();
    } finally {
      await apps.pop()?.close();
      vi.useRealTimers();
    }
  });

  it('starts no worker with JOBS=off', async () => {
    const queue = queueOf(await start({ JOBS: 'off' }));
    await queue.waitUntilReady();

    expect(await queue.getWorkersCount()).toBe(0);
    expect(await queue.getJobSchedulersCount()).toBe(0);
  });

  it('starts, answers and stops while Redis is down', async () => {
    // Nothing listens on port 1.
    const app = await start({ REDIS_URL: 'redis://127.0.0.1:1' });
    await request(app.getHttpServer()).get('/restaurants').expect(200);

    const before = Date.now();
    await apps.pop()?.close();
    expect(Date.now() - before).toBeLessThan(2000);
  });

  it('stops while Redis is connected but silent', async () => {
    const sockets: Socket[] = [];
    // Passes everything on to the real Redis, until we cut it.
    const proxy = createServer((socket) => {
      const real = connect(6380, '127.0.0.1');
      sockets.push(socket, real);
      socket.pipe(real).pipe(socket);
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const { port } = proxy.address() as AddressInfo;
    try {
      const app = await start({ REDIS_URL: `redis://127.0.0.1:${port}/1` });
      await workersReady(queueOf(app), 1);
      for (const socket of sockets) socket.unpipe();

      const before = Date.now();
      await apps.pop()?.close();
      expect(Date.now() - before).toBeLessThan(2000);
    } finally {
      for (const socket of sockets) socket.destroy();
      proxy.close();
    }
  });

  it('finishes the running job before it stops', async () => {
    const app = await start();
    const queue = queueOf(app);
    await workersReady(queue, 1);
    const steps: string[] = [];
    vi.spyOn(app.get(LateOrdersService), 'cancelUnpaid').mockImplementation(
      async () => {
        steps.push('started');
        await new Promise((resolve) => setTimeout(resolve, 300));
        steps.push('finished');
        return 0;
      },
    );
    await queue.add('late-orders', {});
    await vi.waitFor(() => expect(steps).toEqual(['started']));

    await apps.pop()?.close();

    expect(steps).toEqual(['started', 'finished']);
  });
});
