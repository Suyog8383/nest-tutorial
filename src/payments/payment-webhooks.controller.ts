import { Controller, HttpCode, Logger, Post } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ApiOkResponse, ApiSecurity } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { IncomingWebhook, VerifyWebhook } from '@nestjs/webhooks';
import type { z } from 'zod';
import { paymentEventSchema, receivedSchema } from './payments.schemas.js';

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

  /**
   * Answers 200 also to a message we can't use. With an error, the provider
   * would send it again for days, and it would never work.
   */
  @ApiOkResponse({ standardSchema: receivedSchema })
  @Post()
  @HttpCode(200)
  @VerifyWebhook('payments')
  receive(
    @IncomingWebhook() webhook: IncomingWebhook<unknown>,
  ): z.infer<typeof receivedSchema> {
    const { data: event } = paymentEventSchema.safeParse(webhook.payload);
    if (event) {
      this.logger.log(`${event.type} for order ${event.data.reference}`);
    } else {
      this.logger.warn(`Ignored webhook ${webhook.id}: not a payment event`);
    }
    return { received: true };
  }
}
