import { Module } from '@nestjs/common';
import { DrizzleIdempotencyStore } from './idempotency.store.js';

/** Keeps idempotency keys in our database. */
@Module({
  providers: [DrizzleIdempotencyStore],
  exports: [DrizzleIdempotencyStore],
})
export class IdempotencyStoreModule {}
