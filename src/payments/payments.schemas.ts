import { z } from 'zod';
import { idSchema } from '../common/page.js';
import { paymentStatus } from '../db/schema.js';

export const startedPaymentSchema = z.object({
  /** The provider's id. */
  paymentId: z.string(),
  /** The provider's page, where the customer pays. */
  checkoutUrl: z.url(),
});

export type StartedPayment = z.infer<typeof startedPaymentSchema>;

export const paymentSchema = z.object({
  amountPaise: z.int().positive(),
  /** `refund_pending`: the money is on its way back to the customer. */
  status: z.enum(paymentStatus.enumValues),
  createdAt: z.iso.datetime(),
});

export const paymentListSchema = z.object({ items: z.array(paymentSchema) });

export type Payment = z.infer<typeof paymentSchema>;

/** The provider's message about a payment. Its signature is checked before. */
export const paymentEventSchema = z.object({
  type: z.enum(['payment.succeeded', 'payment.failed']),
  data: z.object({
    /** The provider's payment id. */
    id: z.string().min(1),
    /** Whole paise. */
    amount: z.int().positive(),
    currency: z.literal('INR'),
    /** What we sent when the payment started: the order's id. */
    reference: idSchema,
  }),
});

/** Enough to find a payment in a message we can't read. */
export const unreadablePaymentSchema = z.object({
  type: z.literal('payment.succeeded'),
  data: z.object({ id: z.string().max(200) }),
});

export type PaymentEvent = z.infer<typeof paymentEventSchema>;

/** The id of the message that asked for the refund. */
export const failedRefundIdSchema = z.uuid();

export const failedRefundSchema = z.object({
  id: failedRefundIdSchema,
  paymentId: idSchema,
  orderId: idSchema,
  amountPaise: z.int().positive(),
  /** Why the last try failed. */
  error: z.string(),
  failedAt: z.iso.datetime(),
});

export const failedRefundListSchema = z.object({
  items: z.array(failedRefundSchema),
});

export type FailedRefund = z.infer<typeof failedRefundSchema>;

export const retryingSchema = z.object({ retrying: z.literal(true) });

export const receivedSchema = z.object({ received: z.literal(true) });
