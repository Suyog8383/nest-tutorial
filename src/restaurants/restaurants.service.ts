import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Page, PageQuery } from '../common/page.js';
import { isUniqueViolation } from '../db/unique-violation.js';
import { DishPhotosService } from './dish-photos.service.js';
import { MenuCache } from './menu-cache.js';
import { RestaurantsRepository } from './restaurants.repository.js';
import type {
  Dish,
  Menu,
  OwnedRestaurant,
  RestaurantSummary,
} from './restaurants.responses.js';
import type {
  CreateDish,
  CreateRestaurant,
  ListRestaurants,
  ReviewList,
  UpdateDish,
  UpdateRestaurant,
} from './restaurants.schemas.js';

const DISH_NAME_TAKEN = 'This restaurant already has a dish with that name';

@Injectable()
export class RestaurantsService {
  constructor(
    @InjectDrizzle() private readonly db: NodePgDatabase,
    private readonly restaurants: RestaurantsRepository,
    private readonly menus: MenuCache,
    private readonly photos: DishPhotosService,
  ) {}

  list(query: ListRestaurants): Promise<Page<RestaurantSummary>> {
    return this.restaurants.listApproved(query);
  }

  async menu(id: number): Promise<Menu> {
    // Same answer for pending and missing, so nobody learns a pending one exists.
    const menu = await this.menus.get(id, () =>
      this.restaurants.findApprovedMenu(id),
    );
    return found(menu, 'Restaurant');
  }

  listOwned(ownerId: number, query: PageQuery): Promise<Page<OwnedRestaurant>> {
    return this.restaurants.listOwned(ownerId, query);
  }

  async ownedMenu(ownerId: number, id: number): Promise<Menu> {
    return found(
      await this.restaurants.findOwnedMenu(ownerId, id),
      'Restaurant',
    );
  }

  create(ownerId: number, values: CreateRestaurant): Promise<OwnedRestaurant> {
    return this.restaurants.create(ownerId, values);
  }

  async update(
    ownerId: number,
    id: number,
    changes: UpdateRestaurant,
  ): Promise<OwnedRestaurant> {
    const restaurant = found(
      await this.restaurants.update(ownerId, id, changes),
      'Restaurant',
    );
    await this.menus.forget(id);
    return restaurant;
  }

  listByStatus(query: ReviewList): Promise<Page<OwnedRestaurant>> {
    return this.restaurants.listByStatus(query);
  }

  /** Approving twice is fine: the second time changes nothing. */
  async approve(id: number): Promise<OwnedRestaurant> {
    return found(await this.restaurants.approve(id), 'Restaurant');
  }

  /** 404 when the restaurant is missing or somebody else's. */
  async assertOwned(ownerId: number, id: number): Promise<void> {
    if (!(await this.restaurants.isOwned(ownerId, id))) {
      throw new NotFoundException('Restaurant not found');
    }
  }

  async addDish(
    ownerId: number,
    restaurantId: number,
    values: CreateDish,
  ): Promise<Dish> {
    await this.assertOwned(ownerId, restaurantId);
    const dish = await this.restaurants.addDish(restaurantId, values);
    if (!dish) throw new ConflictException(DISH_NAME_TAKEN);
    await this.menus.forget(restaurantId);
    return dish;
  }

  async updateDish(
    ownerId: number,
    restaurantId: number,
    dishId: number,
    changes: UpdateDish,
  ): Promise<Dish> {
    try {
      const dish = found(
        await this.restaurants.updateDish(
          ownerId,
          restaurantId,
          dishId,
          changes,
        ),
        'Dish',
      );
      await this.menus.forget(restaurantId);
      return dish;
    } catch (error) {
      if (isUniqueViolation(error))
        throw new ConflictException(DISH_NAME_TAKEN);
      throw error;
    }
  }

  async deleteDish(
    ownerId: number,
    restaurantId: number,
    dishId: number,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const { photoKey } = found(
        await this.restaurants.deleteDish(tx, ownerId, restaurantId, dishId),
        'Dish',
      );
      if (photoKey) await this.photos.deleteUnused(tx, photoKey);
    });
    await this.menus.forget(restaurantId);
  }
}

/** The value, or a 404 that doesn't say whether it is missing or not yours. */
function found<T>(value: T | null, what: string): T {
  if (value === null) throw new NotFoundException(`${what} not found`);
  return value;
}
