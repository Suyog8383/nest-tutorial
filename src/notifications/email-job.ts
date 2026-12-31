export const EMAILS_QUEUE = 'emails';

/** To the customer. Each has a template with the same name. */
export type OrderEmail =
  'order-paid' | 'order-rejected' | 'order-expired' | 'order-unanswered';

/** No names or addresses: the worker reads those when it sends the email. */
export type EmailJob =
  | { kind: OrderEmail; orderId: number }
  | { kind: 'no-driver'; orderId: number }
  | { kind: 'failed-refunds'; count: string };
