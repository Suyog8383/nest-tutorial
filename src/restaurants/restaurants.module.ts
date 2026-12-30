import { Module } from '@nestjs/common';
import { AdminRestaurantsController } from './admin-restaurants.controller.js';
import { OwnerRestaurantsController } from './owner-restaurants.controller.js';
import { RestaurantPolicy } from './restaurant.policy.js';
import { RestaurantsController } from './restaurants.controller.js';
import { RestaurantsRepository } from './restaurants.repository.js';
import { RestaurantsService } from './restaurants.service.js';
import { StockService } from './stock.service.js';

@Module({
  controllers: [
    RestaurantsController,
    OwnerRestaurantsController,
    AdminRestaurantsController,
  ],
  providers: [
    RestaurantsService,
    RestaurantsRepository,
    RestaurantPolicy,
    StockService,
  ],
  exports: [RestaurantsService, StockService],
})
export class RestaurantsModule {}
