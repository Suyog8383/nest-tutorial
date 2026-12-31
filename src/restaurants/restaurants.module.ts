import { Module } from '@nestjs/common';
import { PhotosModule } from '../photos/photos.module.js';
import { RedisModule } from '../redis/redis.module.js';
import { AdminRestaurantsController } from './admin-restaurants.controller.js';
import { DishPhotosHandler } from './dish-photos.handler.js';
import { DishPhotosService } from './dish-photos.service.js';
import { MenuCache } from './menu-cache.js';
import { OwnerRestaurantsController } from './owner-restaurants.controller.js';
import { RestaurantPolicy } from './restaurant.policy.js';
import { RestaurantsController } from './restaurants.controller.js';
import { RestaurantsRepository } from './restaurants.repository.js';
import { RestaurantsService } from './restaurants.service.js';
import { StockService } from './stock.service.js';

@Module({
  imports: [RedisModule, PhotosModule],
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
    MenuCache,
    DishPhotosService,
    DishPhotosHandler,
  ],
  exports: [RestaurantsService, StockService, MenuCache],
})
export class RestaurantsModule {}
