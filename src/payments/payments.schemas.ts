import { z } from 'zod';
import { idSchema } from '../common/page.js';

export const startedPaymentSchema = z.object({
  /** The provider's id. */
  paymentId: z.string(),
  /** The provider's page, where the customer pays. */
  checkoutUrl: z.url(),
});

export type StartedPayment = z.infer<typeof startedPaymentSchema>;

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

export type PaymentEvent = z.infer<typeof paymentEventSchema>;

export const receivedSchema = z.object({ received: z.literal(true) });
