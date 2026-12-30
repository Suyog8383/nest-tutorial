import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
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

  /** Marks an order's payments for refund, and returns their ids. */
  async startRefunds(tx: Tx, orderId: number): Promise<number[]> {
    const rows = await tx
      .update(payments)
      .set({ status: 'refund_pending' })
      .where(
        and(eq(payments.orderId, orderId), eq(payments.status, 'succeeded')),
      )
      .returning({ id: payments.id });
    return rows.map((row) => row.id);
  }

  /** The provider's id of a payment that waits for its refund, or null. */
  async findRefundPending(id: number): Promise<string | null> {
    const [row] = await this.db
      .select({ providerPaymentId: payments.providerPaymentId })
      .from(payments)
      .where(and(eq(payments.id, id), eq(payments.status, 'refund_pending')));
    return row?.providerPaymentId ?? null;
  }

  async markRefunded(id: number): Promise<void> {
    await this.db
      .update(payments)
      .set({ status: 'refunded', refundedAt: sql`now()` })
      .where(and(eq(payments.id, id), eq(payments.status, 'refund_pending')));
  }

  /** The orders and amounts of these payments, by payment id. */
  async findMany(
    ids: number[],
  ): Promise<Map<number, { orderId: number; amountPaise: number }>> {
    const rows = await this.db
      .select({
        id: payments.id,
        orderId: payments.orderId,
        amountPaise: payments.amountPaise,
      })
      .from(payments)
      .where(inArray(payments.id, ids));
    return new Map(rows.map(({ id, ...payment }) => [id, payment]));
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
