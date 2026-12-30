import { Controller, Get, Param, Query } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ApiOkResponse } from '@nestjs/swagger';
import { idSchema, pageOf } from '../common/page.js';
import type { Page } from '../common/page.js';
import {
  menuSchema,
  restaurantSummarySchema,
} from './restaurants.responses.js';
import type { Menu, RestaurantSummary } from './restaurants.responses.js';
import { listRestaurantsSchema } from './restaurants.schemas.js';
import type { ListRestaurants } from './restaurants.schemas.js';
import { RestaurantsService } from './restaurants.service.js';

@Public()
@Controller('restaurants')
export class RestaurantsController {
  constructor(private readonly restaurants: RestaurantsService) {}

  @ApiOkResponse({ standardSchema: pageOf(restaurantSummarySchema) })
  @Get()
  list(
    @Query({ schema: listRestaurantsSchema }) query: ListRestaurants,
  ): Promise<Page<RestaurantSummary>> {
    return this.restaurants.list(query);
  }

  @ApiOkResponse({ standardSchema: menuSchema })
  @Get(':id/menu')
  menu(@Param('id', { schema: idSchema }) id: number): Promise<Menu> {
    return this.restaurants.menu(id);
  }
}
