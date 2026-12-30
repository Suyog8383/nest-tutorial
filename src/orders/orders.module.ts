import { Module } from '@nestjs/common';
import { RefundsModule } from '../payments/refunds.module.js';
import { RestaurantsModule } from '../restaurants/restaurants.module.js';
import { AdminOrdersController } from './admin-orders.controller.js';
import { CustomerOrdersController } from './customer-orders.controller.js';
import { OrderPolicy } from './order.policy.js';
import { OrdersRepository } from './orders.repository.js';
import { OrdersService } from './orders.service.js';
import { RestaurantOrdersController } from './restaurant-orders.controller.js';

@Module({
  imports: [RestaurantsModule, RefundsModule],
  controllers: [
    CustomerOrdersController,
    RestaurantOrdersController,
    AdminOrdersController,
  ],
  providers: [OrdersService, OrdersRepository, OrderPolicy],
  exports: [OrdersService, OrderPolicy],
})
export class OrdersModule {}
