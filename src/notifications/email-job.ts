export const EMAILS_QUEUE = 'emails';

/** Each has a template with the same name. */
export type OrderEmail =
  'order-paid' | 'order-rejected' | 'order-expired' | 'order-unanswered';

/** Only ids. The worker reads names and addresses when it sends the email. */
export type EmailJob = { kind: OrderEmail; orderId: number };
