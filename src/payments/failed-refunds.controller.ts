import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiOkResponse,
} from '@nestjs/swagger';
import { PaymentPolicy } from './payment.policy.js';
import {
  failedRefundIdSchema,
  failedRefundListSchema,
  retryingSchema,
} from './payments.schemas.js';
import type { FailedRefund } from './payments.schemas.js';
import { RefundsService } from './refunds.service.js';

/** Refunds that were given up. A person decides what happens to them. */
@ApiBearerAuth()
@Can(PaymentPolicy, 'manageRefunds')
@Controller('admin/failed-refunds')
export class FailedRefundsController {
  constructor(private readonly refunds: RefundsService) {}

  @ApiOkResponse({ standardSchema: failedRefundListSchema })
  @Get()
  async list(): Promise<{ items: FailedRefund[] }> {
    return { items: await this.refunds.listFailed() };
  }

  /** 202: the refund is sent after this answer, and may fail again. */
  @ApiAcceptedResponse({ standardSchema: retryingSchema })
  @Post(':id/retry')
  @HttpCode(202)
  async retry(
    @Param('id', { schema: failedRefundIdSchema }) id: string,
  ): Promise<{ retrying: true }> {
    await this.refunds.retryFailed(id);
    return { retrying: true };
  }
}
