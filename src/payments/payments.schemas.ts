import { z } from 'zod';

export const startedPaymentSchema = z.object({
  /** The provider's id. */
  paymentId: z.string(),
  /** The provider's page, where the customer pays. */
  checkoutUrl: z.url(),
});

export type StartedPayment = z.infer<typeof startedPaymentSchema>;
