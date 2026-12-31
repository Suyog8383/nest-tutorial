import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { IdempotencyStorage } from '@nestjs/idempotency';
import type {
  IdempotencyAcquireResult,
  IdempotencyStore,
  IdempotencyStoredPayload,
} from '@nestjs/idempotency';
import { and, eq, gt, inArray, lte } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { idempotencyKeys } from '../db/schema.js';

const { keyHash, expiresAt } = idempotencyKeys;

/**
 * Keeps idempotency keys in PostgreSQL, so they survive a restart and every
 * instance of the app sees them. Each method that writes is one statement, so
 * two requests can't both win. `owner` is one try of one request: a try that
 * lost its lock can't change the record of the next one.
 */
@Injectable()
export class DrizzleIdempotencyStore implements IdempotencyStore {
  constructor(
    @InjectDrizzle() private readonly db: NodePgDatabase,
    storage: IdempotencyStorage,
  ) {
    storage.registerSource(this);
  }

  /** Takes the key, or tells who has it. */
  async acquire(
    key: string,
    owner: string,
    fingerprint: string,
    lockTtl: number,
  ): Promise<IdempotencyAcquireResult> {
    const hash = hashOf(key);
    // Another round only when the row went away between the two statements.
    for (let round = 0; round < 5; round++) {
      const now = Date.now();
      const lock = {
        fingerprint,
        owner,
        response: null,
        expiresAt: now + lockTtl,
      };
      const taken = await this.db
        .insert(idempotencyKeys)
        .values({ keyHash: hash, key, ...lock })
        // An expired row counts as free.
        .onConflictDoUpdate({
          target: keyHash,
          set: lock,
          setWhere: lte(expiresAt, now),
        })
        .returning({ keyHash });
      if (taken.length > 0) return { state: 'acquired' };

      const [row] = await this.db
        .select()
        .from(idempotencyKeys)
        .where(eq(keyHash, hash));
      if (row && row.expiresAt > now) {
        const { fingerprint: saved, response } = row;
        return response === null
          ? { state: 'in-flight', fingerprint: saved }
          : { state: 'completed', fingerprint: saved, response };
      }
    }
    throw new Error('The idempotency record kept changing');
  }

  /** Saves the answer, to repeat it for the same key. */
  async complete(
    key: string,
    owner: string,
    response: IdempotencyStoredPayload,
    ttl: number,
  ): Promise<boolean> {
    const now = Date.now();
    const rows = await this.db
      .update(idempotencyKeys)
      .set({ owner: null, response, expiresAt: now + ttl })
      .where(ownedBy(key, owner, now))
      .returning({ keyHash });
    return rows.length === 1;
  }

  /** Frees the key after an error on our side, so a retry can run. */
  async release(key: string, owner: string): Promise<boolean> {
    const rows = await this.db
      .delete(idempotencyKeys)
      .where(ownedBy(key, owner, Date.now()))
      .returning({ keyHash });
    return rows.length === 1;
  }

  /** Deletes at most `limit` expired records, and returns how many. */
  async prune(limit: number): Promise<number> {
    const isExpired = lte(expiresAt, Date.now());
    const expired = this.db
      .select({ keyHash })
      .from(idempotencyKeys)
      .where(isExpired)
      .limit(limit);
    const rows = await this.db
      .delete(idempotencyKeys)
      // Checks again: a new request may have taken the key a moment ago.
      .where(and(inArray(keyHash, expired), isExpired))
      .returning({ keyHash });
    return rows.length;
  }

  /** Keeps the lock while a slow request still runs. */
  async extend(key: string, owner: string, lockTtl: number): Promise<boolean> {
    const now = Date.now();
    const rows = await this.db
      .update(idempotencyKeys)
      .set({ expiresAt: now + lockTtl })
      .where(ownedBy(key, owner, now))
      .returning({ keyHash });
    return rows.length === 1;
  }
}

function ownedBy(key: string, owner: string, now: number) {
  return and(
    eq(keyHash, hashOf(key)),
    eq(idempotencyKeys.owner, owner),
    gt(expiresAt, now),
  );
}

const hashOf = (key: string) => createHash('sha256').update(key).digest('hex');
