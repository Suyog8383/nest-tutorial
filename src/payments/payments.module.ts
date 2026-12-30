import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module.js';
import { PaymentWebhooksController } from './payment-webhooks.controller.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { RefundsModule } from './refunds.module.js';

@Module({
  imports: [OrdersModule, RefundsModule],
  controllers: [PaymentsController, PaymentWebhooksController],
  providers: [PaymentsService],
})
export class PaymentsModule {}
