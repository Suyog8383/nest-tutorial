import { Module } from '@nestjs/common';
import { RestaurantsModule } from '../restaurants/restaurants.module.js';
import { AdminOrdersController } from './admin-orders.controller.js';
import { CustomerOrdersController } from './customer-orders.controller.js';
import { OrderPolicy } from './order.policy.js';
import { OrdersRepository } from './orders.repository.js';
import { OrdersService } from './orders.service.js';

@Module({
  imports: [RestaurantsModule],
  controllers: [CustomerOrdersController, AdminOrdersController],
  providers: [OrdersService, OrdersRepository, OrderPolicy],
})
export class OrdersModule {}
