import { Controller, HttpCode, Logger, Post } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { ApiOkResponse, ApiSecurity } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { IncomingWebhook, VerifyWebhook } from '@nestjs/webhooks';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { z } from 'zod';
import {
  paymentEventSchema,
  receivedSchema,
  unreadablePaymentSchema,
} from './payments.schemas.js';
import { PaymentsService } from './payments.service.js';

/**
 * Messages from the payment provider. It has no account here: its signature
 * proves who sent the message, and that nobody changed it on the way.
 */
@Public()
@ApiSecurity('webhook-signature')
// The provider sends many messages from a few addresses.
@SkipThrottle({ default: true, account: true })
@Controller('webhooks/payments')
export class PaymentWebhooksController {
  private readonly logger = new Logger(PaymentWebhooksController.name);

  constructor(
    @InjectDrizzle() private readonly db: NodePgDatabase,
    private readonly payments: PaymentsService,
  ) {}

  /**
   * Answers 200 also to a message we can't use. With an error, the provider
   * would send it again for days, and it would never work.
   */
  @ApiOkResponse({ standardSchema: receivedSchema })
  @Post()
  @HttpCode(200)
  @VerifyWebhook('payments')
  async receive(
    @IncomingWebhook() webhook: IncomingWebhook<unknown>,
  ): Promise<z.infer<typeof receivedSchema>> {
    const { data: event } = paymentEventSchema.safeParse(webhook.payload);
    if (!event) {
      this.logIgnored(webhook);
      return { received: true };
    }
    // The message's id and what it changes are saved together, or not at all.
    // A message we have seen before changes nothing.
    const { duplicate } = await this.db.transaction(async (tx) =>
      webhook.processInTransaction(tx, () => this.payments.record(tx, event)),
    );
    const note = duplicate ? ', seen before' : '';
    this.logger.log(`${event.type} for order ${event.data.reference}${note}`);
    return { received: true };
  }

  private logIgnored({ id, payload }: IncomingWebhook<unknown>): void {
    const { data: payment } = unreadablePaymentSchema.safeParse(payload);
    if (payment) {
      // Somebody paid and we don't know for what: a person must look at it.
      this.logger.error(
        `Can't read webhook ${id} about paid payment ${JSON.stringify(payment.data.id)}`,
      );
    } else {
      this.logger.warn(`Ignored webhook ${id}: not a payment event`);
    }
  }
}
