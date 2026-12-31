import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { InjectDisk, StorageDisk } from '@nestjs/storage';
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { toPage } from '../common/page.js';
import type { Page, PageQuery } from '../common/page.js';
import { dishes, restaurants } from '../db/schema.js';
import type { Tx } from '../db/transaction.js';
import { PHOTOS_DISK } from '../photos/photos.module.js';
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
  quantity: dishes.quantity,
  photoKey: dishes.photoKey,
};
type DishRow = Pick<typeof dishes.$inferSelect, keyof typeof dishColumns>;

@Injectable()
export class RestaurantsRepository {
  constructor(
    @InjectDrizzle() private readonly db: NodePgDatabase,
    @InjectDisk(PHOTOS_DISK) private readonly photos: StorageDisk,
  ) {}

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
    return row ? this.toDish(row) : null;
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
    return row ? this.toDish(row) : null;
  }

  async isOwnedDish(
    ownerId: number,
    restaurantId: number,
    dishId: number,
  ): Promise<boolean> {
    const condition = this.ownedDish(ownerId, restaurantId, dishId);
    return (await this.db.$count(dishes, condition)) > 0;
  }

  /** Null when the dish is missing or in somebody else's restaurant. */
  async setPhoto(
    tx: Tx,
    ownerId: number,
    restaurantId: number,
    dishId: number,
    photoKey: string | null,
  ): Promise<{ dish: Dish; oldKey: string | null } | null> {
    // Locked, so of two uploads at once the second one sees the first one's key.
    const [old] = await tx
      .select({ key: dishes.photoKey })
      .from(dishes)
      .where(this.ownedDish(ownerId, restaurantId, dishId))
      .for('update');
    if (!old) return null;
    const [row] = await tx
      .update(dishes)
      .set({ photoKey })
      .where(eq(dishes.id, dishId))
      .returning(dishColumns);
    return { dish: this.toDish(row), oldKey: old.key };
  }

  async isPhotoUsed(key: string): Promise<boolean> {
    return (await this.db.$count(dishes, eq(dishes.photoKey, key))) > 0;
  }

  /** Null when the dish is missing or in somebody else's restaurant. */
  async deleteDish(
    tx: Tx,
    ownerId: number,
    restaurantId: number,
    dishId: number,
  ): Promise<{ photoKey: string | null } | null> {
    const [deleted] = await tx
      .delete(dishes)
      .where(this.ownedDish(ownerId, restaurantId, dishId))
      .returning({ photoKey: dishes.photoKey });
    return deleted ?? null;
  }

  /** The dish has this id, and its restaurant is the user's. */
  private ownedDish(ownerId: number, restaurantId: number, dishId: number) {
    const mine = this.db
      .select({ id: restaurants.id })
      .from(restaurants)
      .where(owned(ownerId, restaurantId));
    return and(eq(dishes.id, dishId), inArray(dishes.restaurantId, mine));
  }

  private toDish({ photoKey, ...dish }: DishRow): Dish {
    return { ...dish, photoUrl: photoKey && this.photos.url(photoKey) };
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
      dishes: rows.flatMap(({ dish }) => (dish ? [this.toDish(dish)] : [])),
    };
  }
}

/** The restaurant has this id and belongs to this user. */
const owned = (ownerId: number, id: number) =>
  and(eq(restaurants.id, id), eq(restaurants.ownerId, ownerId));
