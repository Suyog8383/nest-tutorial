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
  /** How many are left. Null means no limit. */
  quantity: z.int().min(0).nullable(),
  /** A new photo gets a new address. Null means no photo. */
  photoUrl: z.url().nullable(),
});

export const menuSchema = z.object({
  restaurant: restaurantSummarySchema,
  dishes: z.array(dishSchema),
});

export type RestaurantSummary = z.infer<typeof restaurantSummarySchema>;
export type OwnedRestaurant = z.infer<typeof ownedRestaurantSchema>;
export type Dish = z.infer<typeof dishSchema>;
export type Menu = z.infer<typeof menuSchema>;
