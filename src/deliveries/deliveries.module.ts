import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module.js';
import { DeliveriesController } from './deliveries.controller.js';
import { DeliveriesRepository } from './deliveries.repository.js';
import { DeliveriesService } from './deliveries.service.js';
import { DeliveryPolicy } from './delivery.policy.js';

@Module({
  imports: [OrdersModule],
  controllers: [DeliveriesController],
  providers: [DeliveriesService, DeliveriesRepository, DeliveryPolicy],
})
export class DeliveriesModule {}
