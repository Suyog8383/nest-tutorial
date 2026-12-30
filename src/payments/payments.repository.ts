import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { desc, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { payments } from '../db/schema.js';
import type { Tx } from '../db/transaction.js';
import type { Payment } from './payments.schemas.js';

@Injectable()
export class PaymentsRepository {
  constructor(@InjectDrizzle() private readonly db: NodePgDatabase) {}

  /**
   * Saves a payment that still has to go back. Null when this payment is
   * already saved: another message told us about it.
   */
  async add(
    tx: Tx,
    payment: {
      orderId: number;
      providerPaymentId: string;
      amountPaise: number;
    },
  ): Promise<number | null> {
    const [row] = await tx
      .insert(payments)
      .values({ ...payment, status: 'refund_pending' })
      .onConflictDoNothing({ target: payments.providerPaymentId })
      .returning({ id: payments.id });
    return row?.id ?? null;
  }

  /** The payment paid for its order, so we keep the money. */
  async markSucceeded(tx: Tx, id: number): Promise<void> {
    await tx
      .update(payments)
      .set({ status: 'succeeded' })
      .where(eq(payments.id, id));
  }

  /** Newest first. */
  async list(orderId: number): Promise<Payment[]> {
    const rows = await this.db
      .select({
        amountPaise: payments.amountPaise,
        status: payments.status,
        createdAt: payments.createdAt,
      })
      .from(payments)
      .where(eq(payments.orderId, orderId))
      .orderBy(desc(payments.id));
    return rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
    }));
  }
}
