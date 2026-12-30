import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CacheModule } from '@nestjs/cache-manager';
import KeyvRedis from '@keyv/redis';
import { Keyv } from 'keyv';
import type { Env } from '../config/env.js';
import { logOnce } from './log-once.js';

/**
 * Drops the connection when the app stops. The normal way waits for Redis to
 * answer, forever if it doesn't, and a cache has nothing to save.
 */
class CacheConnection extends KeyvRedis<unknown> {
  override disconnect(): Promise<void> {
    return super.disconnect(true);
  }
}

/**
 * Redis holds copies, never the only version of something. The app also starts
 * and answers without it.
 */
@Module({
  imports: [
    CacheModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const connection = new CacheConnection({
          url: config.get('REDIS_URL', { infer: true }),
          // Without a connection, fail at once instead of waiting for one.
          disableOfflineQueue: true,
          // Redis answers a ping every second. When the connection is silent
          // for 3 seconds, it is dead: open a new one.
          pingInterval: 1000,
          socket: {
            connectTimeout: 2000,
            socketTimeout: 3000,
            reconnectStrategy: (tries: number) =>
              Math.min(100 * 2 ** tries, 2000),
          },
        });
        const store = new Keyv({ store: connection });
        store.on('error', logOnce(new Logger('RedisCache')));
        return { stores: [store] };
      },
    }),
  ],
  exports: [CacheModule],
})
export class RedisModule {}
