import { z } from 'zod';
import { restaurantStatus } from '../db/schema.js';

/** What customers may see. The owner and status stay internal. */
export const restaurantSummarySchema = z.object({
  id: z.int().positive(),
  name: z.string(),
  city: z.string(),
});

/** What the owner sees of their own restaurant. */
export const ownedRestaurantSchema = restaurantSummarySchema.extend({
  status: z.enum(restaurantStatus.enumValues),
});

export const dishSchema = z.object({
  id: z.int().positive(),
  name: z.string(),
  /** Whole paise. */
  pricePaise: z.int().positive().meta({ example: 24900 }),
  isAvailable: z.boolean(),
});

export const menuSchema = z.object({
  restaurant: restaurantSummarySchema,
  dishes: z.array(dishSchema),
});

/** One page of a list. `nextCursor` is null on the last page. */
export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.int().positive().nullable() });

export type RestaurantSummary = z.infer<typeof restaurantSummarySchema>;
export type OwnedRestaurant = z.infer<typeof ownedRestaurantSchema>;
export type Dish = z.infer<typeof dishSchema>;
export type Menu = z.infer<typeof menuSchema>;
export type Page<T> = { items: T[]; nextCursor: number | null };
