import { Injectable } from '@nestjs/common';
import { RestaurantsRepository } from './restaurants.repository.js';
import type { Page, RestaurantSummary } from './restaurants.repository.js';
import type { ListRestaurants } from './restaurants.schemas.js';

@Injectable()
export class RestaurantsService {
  constructor(private readonly restaurants: RestaurantsRepository) {}

  list(query: ListRestaurants): Promise<Page<RestaurantSummary>> {
    return this.restaurants.listApproved(query);
  }
}
