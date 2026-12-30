import { createClient } from '@keyv/redis';
import { TEST_REDIS_URL } from './test-redis-url.js';

/** A connection to the tests' own Redis database. Close it after the tests. */
export async function openTestRedis() {
  const redis = createClient({ url: TEST_REDIS_URL });
  redis.on('error', (error) => console.error(error));
  await redis.connect();
  return redis;
}

/** Ids start again from 1 for each test, so old entries would be wrong. */
export async function emptyRedis(): Promise<void> {
  const redis = await openTestRedis();
  await redis.flushDb();
  await redis.close();
}
