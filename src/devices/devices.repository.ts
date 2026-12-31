import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, lt, notInArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { devices } from '../db/schema.js';

export type Device = { id: number; userId: number; token: string };

@Injectable()
export class DevicesRepository {
  constructor(@InjectDrizzle() private readonly db: NodePgDatabase) {}

  /** One statement, so a token never has two users, also for two at once. */
  async save(userId: number, token: string): Promise<{ id: number }> {
    const [device] = await this.db
      .insert(devices)
      .values({ userId, token })
      .onConflictDoUpdate({
        target: devices.token,
        set: { userId, lastSeenAt: sql`now()` },
      })
      .returning({ id: devices.id });
    return device;
  }

  /** Deletes all but the `count` devices of this user that were seen last. */
  async keepNewest(userId: number, count: number): Promise<void> {
    const newest = this.db
      .select({ id: devices.id })
      .from(devices)
      .where(eq(devices.userId, userId))
      .orderBy(desc(devices.lastSeenAt), desc(devices.id))
      .limit(count);
    await this.db
      .delete(devices)
      .where(and(eq(devices.userId, userId), notInArray(devices.id, newest)));
  }

  async find(id: number): Promise<Device | null> {
    const [device] = await this.db
      .select({
        id: devices.id,
        userId: devices.userId,
        token: devices.token,
      })
      .from(devices)
      .where(eq(devices.id, id));
    return device ?? null;
  }

  async listIds(userId: number): Promise<number[]> {
    const rows = await this.db
      .select({ id: devices.id })
      .from(devices)
      .where(eq(devices.userId, userId));
    return rows.map(({ id }) => id);
  }

  /** False when this user has no such device. */
  async deleteOwned(userId: number, id: number): Promise<boolean> {
    const rows = await this.db
      .delete(devices)
      .where(and(eq(devices.id, id), eq(devices.userId, userId)))
      .returning({ id: devices.id });
    return rows.length > 0;
  }

  async delete(id: number): Promise<void> {
    await this.db.delete(devices).where(eq(devices.id, id));
  }

  /** Returns how many. */
  async deleteUnseen(days: number): Promise<number> {
    const { rowCount } = await this.db
      .delete(devices)
      .where(
        lt(devices.lastSeenAt, sql`now() - make_interval(days => ${days})`),
      );
    return rowCount ?? 0;
  }
}
