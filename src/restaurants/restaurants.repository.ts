import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { dishes, restaurants } from '../db/schema.js';
import type {
  CreateDish,
  CreateRestaurant,
  ListRestaurants,
  PageQuery,
  ReviewList,
  UpdateDish,
  UpdateRestaurant,
} from './restaurants.schemas.js';

/** What customers may see. The owner and status stay internal. */
export type RestaurantSummary = { id: number; name: string; city: string };

/** What the owner sees of their own restaurant. */
export type OwnedRestaurant = RestaurantSummary & {
  status: 'pending' | 'approved';
};

export type Dish = {
  id: number;
  name: string;
  pricePaise: number;
  isAvailable: boolean;
};

export type Page<T> = { items: T[]; nextCursor: number | null };

export type Menu = { restaurant: RestaurantSummary; dishes: Dish[] };

const summaryColumns = {
  id: restaurants.id,
  name: restaurants.name,
  city: restaurants.city,
};

const ownedColumns = { ...summaryColumns, status: restaurants.status };

const dishColumns = {
  id: dishes.id,
  name: dishes.name,
  pricePaise: dishes.pricePaise,
  isAvailable: dishes.isAvailable,
};

@Injectable()
export class RestaurantsRepository {
  constructor(@InjectDrizzle() private readonly db: NodePgDatabase) {}

  async listApproved({
    city,
    after,
    limit,
  }: ListRestaurants): Promise<Page<RestaurantSummary>> {
    const rows = await this.db
      .select(summaryColumns)
      .from(restaurants)
      .where(
        and(
          eq(restaurants.status, 'approved'),
          city ? sql`lower(${restaurants.city}) = lower(${city})` : undefined,
          after ? gt(restaurants.id, after) : undefined,
        ),
      )
      .orderBy(asc(restaurants.id))
      .limit(limit + 1);
    return toPage(rows, limit);
  }

  async listOwned(
    ownerId: number,
    { after, limit }: PageQuery,
  ): Promise<Page<OwnedRestaurant>> {
    const rows = await this.db
      .select(ownedColumns)
      .from(restaurants)
      .where(
        and(
          eq(restaurants.ownerId, ownerId),
          after ? gt(restaurants.id, after) : undefined,
        ),
      )
      .orderBy(asc(restaurants.id))
      .limit(limit + 1);
    return toPage(rows, limit);
  }

  async listByStatus({
    status,
    after,
    limit,
  }: ReviewList): Promise<Page<OwnedRestaurant>> {
    const rows = await this.db
      .select(ownedColumns)
      .from(restaurants)
      .where(
        and(
          eq(restaurants.status, status),
          after ? gt(restaurants.id, after) : undefined,
        ),
      )
      .orderBy(asc(restaurants.id))
      .limit(limit + 1);
    return toPage(rows, limit);
  }

  /** Null when the restaurant is missing. */
  async approve(id: number): Promise<OwnedRestaurant | null> {
    const [row] = await this.db
      .update(restaurants)
      .set({ status: 'approved' })
      .where(eq(restaurants.id, id))
      .returning(ownedColumns);
    return row ?? null;
  }

  /** Null when the restaurant is missing or not approved. */
  findApprovedMenu(id: number): Promise<Menu | null> {
    return this.findMenu(
      and(eq(restaurants.id, id), eq(restaurants.status, 'approved')),
    );
  }

  /** Null when the restaurant is missing or somebody else's. */
  findOwnedMenu(ownerId: number, id: number): Promise<Menu | null> {
    return this.findMenu(owned(ownerId, id));
  }

  async isOwned(ownerId: number, id: number): Promise<boolean> {
    return (await this.db.$count(restaurants, owned(ownerId, id))) > 0;
  }

  async create(
    ownerId: number,
    values: CreateRestaurant,
  ): Promise<OwnedRestaurant> {
    const [row] = await this.db
      .insert(restaurants)
      .values({ ...values, ownerId })
      .returning(ownedColumns);
    return row;
  }

  /** Null when the restaurant is missing or somebody else's. */
  async update(
    ownerId: number,
    id: number,
    changes: UpdateRestaurant,
  ): Promise<OwnedRestaurant | null> {
    const [row] = await this.db
      .update(restaurants)
      .set(changes)
      .where(owned(ownerId, id))
      .returning(ownedColumns);
    return row ?? null;
  }

  /** Null when the restaurant already has a dish with this name. */
  async addDish(
    restaurantId: number,
    values: CreateDish,
  ): Promise<Dish | null> {
    const [row] = await this.db
      .insert(dishes)
      .values({ ...values, restaurantId })
      .onConflictDoNothing({ target: [dishes.restaurantId, dishes.name] })
      .returning(dishColumns);
    return row ?? null;
  }

  /** Null when the dish is missing or in somebody else's restaurant. */
  async updateDish(
    ownerId: number,
    restaurantId: number,
    dishId: number,
    changes: UpdateDish,
  ): Promise<Dish | null> {
    const [row] = await this.db
      .update(dishes)
      .set(changes)
      .where(this.ownedDish(ownerId, restaurantId, dishId))
      .returning(dishColumns);
    return row ?? null;
  }

  /** False when the dish is missing or in somebody else's restaurant. */
  async deleteDish(
    ownerId: number,
    restaurantId: number,
    dishId: number,
  ): Promise<boolean> {
    const deleted = await this.db
      .delete(dishes)
      .where(this.ownedDish(ownerId, restaurantId, dishId))
      .returning({ id: dishes.id });
    return deleted.length > 0;
  }

  /** The dish has this id, and its restaurant is the user's. */
  private ownedDish(ownerId: number, restaurantId: number, dishId: number) {
    const mine = this.db
      .select({ id: restaurants.id })
      .from(restaurants)
      .where(owned(ownerId, restaurantId));
    return and(eq(dishes.id, dishId), inArray(dishes.restaurantId, mine));
  }

  private async findMenu(condition: SQL | undefined): Promise<Menu | null> {
    // A left join keeps a restaurant that has no dishes: one row, dish null.
    const rows = await this.db
      .select({ restaurant: summaryColumns, dish: dishColumns })
      .from(restaurants)
      .leftJoin(dishes, eq(dishes.restaurantId, restaurants.id))
      .where(condition)
      .orderBy(sql`lower(${dishes.name})`, asc(dishes.id));

    if (rows.length === 0) return null;
    return {
      restaurant: rows[0].restaurant,
      dishes: rows.flatMap(({ dish }) => (dish ? [dish] : [])),
    };
  }
}

/** The restaurant has this id and belongs to this user. */
const owned = (ownerId: number, id: number) =>
  and(eq(restaurants.id, id), eq(restaurants.ownerId, ownerId));

/** Takes one row more than `limit`: that row tells us there is a next page. */
function toPage<T extends { id: number }>(rows: T[], limit: number): Page<T> {
  const items = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
}
