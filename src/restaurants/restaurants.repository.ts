import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { restaurants } from '../db/schema.js';
import type { ListRestaurants } from './restaurants.schemas.js';

/** What customers may see. The owner and status stay internal. */
export type RestaurantSummary = { id: number; name: string; city: string };

export type Page<T> = { items: T[]; nextCursor: number | null };

const summaryColumns = {
  id: restaurants.id,
  name: restaurants.name,
  city: restaurants.city,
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
      // One extra row tells us whether there is a next page.
      .limit(limit + 1);

    const items = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
  }
}
