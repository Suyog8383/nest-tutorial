import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { idSchema, pageOf } from '../common/page.js';
import type { Page } from '../common/page.js';
import { RestaurantPolicy } from './restaurant.policy.js';
import { ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';
import { ownedRestaurantSchema } from './restaurants.responses.js';
import type { OwnedRestaurant } from './restaurants.responses.js';
import { reviewListSchema } from './restaurants.schemas.js';
import type { ReviewList } from './restaurants.schemas.js';
import { RestaurantsService } from './restaurants.service.js';

/** Admins check new restaurants before customers can see them. */
@ApiBearerAuth()
@Can(RestaurantPolicy, 'approve')
@Controller('admin/restaurants')
export class AdminRestaurantsController {
  constructor(private readonly restaurants: RestaurantsService) {}

  @ApiOkResponse({ standardSchema: pageOf(ownedRestaurantSchema) })
  @Get()
  list(
    @Query({ schema: reviewListSchema }) query: ReviewList,
  ): Promise<Page<OwnedRestaurant>> {
    return this.restaurants.listByStatus(query);
  }

  @ApiOkResponse({ standardSchema: ownedRestaurantSchema })
  @Post(':id/approve')
  @HttpCode(200)
  approve(
    @Param('id', { schema: idSchema }) id: number,
  ): Promise<OwnedRestaurant> {
    return this.restaurants.approve(id);
  }
}
