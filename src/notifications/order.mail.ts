import { Injectable } from '@nestjs/common';
import type { Mailable } from '@nestjs/mail';
import type { OrderEmail } from './email-job.js';
import type { OrderForEmail } from './notifications.repository.js';

const SUBJECTS: Record<OrderEmail, (id: number) => string> = {
  'order-paid': (id) => `Order #${id} is paid`,
  'order-rejected': (id) => `Order #${id} was rejected`,
  'order-expired': (id) => `Order #${id} was cancelled`,
  'order-unanswered': (id) => `Order #${id} was cancelled`,
};

/** Every email to a customer about an order. */
@Injectable()
export class OrderMail implements Mailable<{
  kind: OrderEmail;
  order: OrderForEmail;
}> {
  render({ kind, order }: { kind: OrderEmail; order: OrderForEmail }) {
    return {
      subject: SUBJECTS[kind](order.id),
      template: kind,
      // The template escapes these, so a name can't add HTML.
      context: {
        id: order.id,
        customer: order.customer.name,
        restaurant: order.restaurant,
        total: rupees(order.totalPaise),
        items: order.items.map(({ name, pricePaise, quantity }) => ({
          name,
          quantity,
          price: rupees(pricePaise * quantity),
        })),
      },
    };
  }
}

const format = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
});
const rupees = (paise: number) => format.format(paise / 100);
