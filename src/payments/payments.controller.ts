import { Controller, HttpCode, Param, Post } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';
import { idSchema } from '../common/page.js';
import { OrderPolicy } from '../orders/order.policy.js';
import type { User } from '../users/user.js';
import { startedPaymentSchema } from './payments.schemas.js';
import type { StartedPayment } from './payments.schemas.js';
import { PaymentsService } from './payments.service.js';

/** What a customer may do to pay for their own order. */
@ApiBearerAuth()
@Can(OrderPolicy, 'order')
@Controller('orders')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  /** The same order always gets the same payment, so 200 and not 201. */
  @ApiOkResponse({ standardSchema: startedPaymentSchema })
  @Post(':id/payment')
  @HttpCode(200)
  start(
    @CurrentUser() user: User,
    @Param('id', { schema: idSchema }) id: number,
  ): Promise<StartedPayment> {
    return this.payments.start(user.id, id);
  }
}
