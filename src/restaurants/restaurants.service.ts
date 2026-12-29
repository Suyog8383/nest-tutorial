import { Injectable, NotFoundException } from '@nestjs/common';
import { RestaurantsRepository } from './restaurants.repository.js';
import type {
  Menu,
  Page,
  RestaurantSummary,
} from './restaurants.repository.js';
import type { ListRestaurants } from './restaurants.schemas.js';

@Injectable()
export class RestaurantsService {
  constructor(private readonly restaurants: RestaurantsRepository) {}

  list(query: ListRestaurants): Promise<Page<RestaurantSummary>> {
    return this.restaurants.listApproved(query);
  }

  async menu(id: number): Promise<Menu> {
    const menu = await this.restaurants.findApprovedMenu(id);
    // Same answer for pending and missing, so nobody learns a pending one exists.
    if (!menu) throw new NotFoundException('Restaurant not found');
    return menu;
  }
}
