import { Injectable } from '@nestjs/common';
import type { Mailable } from '@nestjs/mail';

export type AdminMailData =
  | { kind: 'no-driver'; orderId: number; restaurant: string }
  | { kind: 'failed-refunds'; count: string };

/** Tells admins about something that only a person can solve. */
@Injectable()
export class AdminMail implements Mailable<AdminMailData> {
  render(data: AdminMailData) {
    const subject =
      data.kind === 'no-driver'
        ? `Order #${data.orderId} has no driver`
        : `Refunds need your help: ${data.count}`;
    return { subject, template: data.kind, context: data };
  }
}
