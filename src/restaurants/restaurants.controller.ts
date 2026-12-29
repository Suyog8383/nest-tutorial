import { Controller, Get, Param, Query } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import type {
  Menu,
  Page,
  RestaurantSummary,
} from './restaurants.repository.js';
import { idSchema, listRestaurantsSchema } from './restaurants.schemas.js';
import type { ListRestaurants } from './restaurants.schemas.js';
import { RestaurantsService } from './restaurants.service.js';

@Public()
@Controller('restaurants')
export class RestaurantsController {
  constructor(private readonly restaurants: RestaurantsService) {}

  @Get()
  list(
    @Query({ schema: listRestaurantsSchema }) query: ListRestaurants,
  ): Promise<Page<RestaurantSummary>> {
    return this.restaurants.list(query);
  }

  @Get(':id/menu')
  menu(@Param('id', { schema: idSchema }) id: number): Promise<Menu> {
    return this.restaurants.menu(id);
  }
}
