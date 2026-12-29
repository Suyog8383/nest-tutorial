import { Injectable } from '@nestjs/common';
import { AuthenticationStorage } from '@nestjs/authentication';
import type {
  RefreshTokenRecord,
  RefreshTokenStore,
} from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, inArray, isNull, lte } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { refreshTokens } from '../db/schema.js';

/**
 * Keeps refresh tokens in PostgreSQL. The `id` it gets is the token's SHA-256
 * hash, so the table never holds a token somebody could use.
 */
@Injectable()
export class RefreshTokenDrizzleStore implements RefreshTokenStore {
  constructor(
    @InjectDrizzle() private readonly db: NodePgDatabase,
    storage: AuthenticationStorage,
  ) {
    storage.registerSource({ refreshTokens: this });
  }

  async getRefreshToken(id: string): Promise<RefreshTokenRecord | undefined> {
    const [row] = await this.db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.id, id));
    if (!row) return undefined;

    const { revoked: _, usedAt, claims, ...token } = row;
    // The package expects empty fields to be absent, not null.
    return { ...token, ...(usedAt && { usedAt }), ...(claims && { claims }) };
  }

  /** Also deletes logins that are over, so the table doesn't grow forever. */
  async saveRefreshToken(record: RefreshTokenRecord): Promise<void> {
    await this.db.insert(refreshTokens).values(record);
    const expired = this.lockedIds(
      lte(refreshTokens.familyExpiresAt, record.createdAt),
    );
    await this.db
      .delete(refreshTokens)
      .where(inArray(refreshTokens.id, expired));
  }

  /**
   * One conditional UPDATE, so of two requests with the same token only one
   * gets `true`. The other is treated as a stolen token.
   */
  async markRefreshTokenUsed(id: string, at: Date): Promise<boolean> {
    const updated = await this.db
      .update(refreshTokens)
      .set({ usedAt: at })
      .where(and(eq(refreshTokens.id, id), isNull(refreshTokens.usedAt)))
      .returning({ id: refreshTokens.id });
    return updated.length === 1;
  }

  async revokeRefreshTokenFamily(familyId: string): Promise<void> {
    await this.revoke(eq(refreshTokens.familyId, familyId));
  }

  /** One revoked token is enough: that also covers tokens saved afterwards. */
  async isRefreshTokenFamilyRevoked(familyId: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: refreshTokens.id })
      .from(refreshTokens)
      .where(
        and(
          eq(refreshTokens.familyId, familyId),
          eq(refreshTokens.revoked, true),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async revokeUserRefreshTokens(userId: string): Promise<void> {
    await this.revoke(eq(refreshTokens.userId, userId));
  }

  private async revoke(condition: SQL): Promise<void> {
    await this.db
      .update(refreshTokens)
      .set({ revoked: true })
      .where(inArray(refreshTokens.id, this.lockedIds(condition)));
  }

  /**
   * Locks the rows in id order. Two queries locking the same rows in different
   * orders would wait for each other forever (a deadlock).
   */
  private lockedIds(condition: SQL) {
    return this.db
      .select({ id: refreshTokens.id })
      .from(refreshTokens)
      .where(condition)
      .orderBy(refreshTokens.id)
      .for('update');
  }
}
