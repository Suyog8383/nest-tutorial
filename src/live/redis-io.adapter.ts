import { Logger } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';
import type { Env } from '../config/env.js';
import { logOnce } from '../redis/log-once.js';

/**
 * socket.io doesn't look at the result of its Redis commands, and a failure
 * nobody looks at stops the app. An update that gets lost is fine: clients ask
 * for the order after they connect.
 */
class LiveConnection extends Redis {
  override sendCommand(
    ...args: Parameters<Redis['sendCommand']>
  ): ReturnType<Redis['sendCommand']> {
    const result = super.sendCommand(...args);
    Promise.resolve(result).catch(() => {});
    return result;
  }
}

/**
 * An instance only knows its own connections. Through Redis it also passes
 * each update to the other instances. Without Redis, an update reaches only the
 * connections of the instance that sends it.
 */
class RedisIoAdapter extends IoAdapter {
  private readonly connections: Redis[] = [];
  private pings?: NodeJS.Timeout;

  constructor(
    app: INestApplication,
    private readonly redisUrl: string,
  ) {
    super(app);
  }

  override createIOServer(port: number, options?: ServerOptions): Server {
    const server = super.createIOServer(port, options) as Server;
    const onError = logOnce(new Logger('RedisLive'));
    const connect = (more: {
      enableOfflineQueue?: boolean;
      autoResendUnfulfilledCommands?: boolean;
      maxRetriesPerRequest?: null;
    }) => {
      const connection = new LiveConnection(this.redisUrl, {
        connectTimeout: 2000,
        // No answer for 3 seconds: the connection is dead, open a new one.
        socketTimeout: 3000,
        retryStrategy: (tries) => Math.min(100 * 2 ** tries, 2000),
        ...more,
      });
      connection.on('error', onError);
      this.connections.push(connection);
      return connection;
    };
    // Updates that can't be sent now are dropped: later they are old news.
    const publisher = connect({
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
    });
    // A connection that listens can't do anything else, so it's a second one.
    // It waits for Redis as long as it takes.
    const subscriber = connect({ maxRetriesPerRequest: null });
    // Listening sends nothing, so without this a dead connection stays unseen.
    this.pings = setInterval(() => {
      if (subscriber.status === 'ready') void subscriber.ping();
    }, 1000);
    // Redis shares channels between its databases, and we don't want that:
    // the tests use another database than the app you are running.
    const key = `live:${publisher.options.db}`;
    server.adapter(createAdapter(publisher, subscriber, { key }));
    return server;
  }

  /** Doesn't wait for Redis: there is nothing to save. */
  override async dispose(): Promise<void> {
    clearInterval(this.pings);
    for (const connection of this.connections.splice(0)) {
      connection.disconnect();
    }
    await super.dispose();
  }
}

/** Call this before the app starts. */
export function setupLive(app: INestApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const redisUrl = config.get('REDIS_URL', { infer: true });
  app.useWebSocketAdapter(new RedisIoAdapter(app, redisUrl));
}
