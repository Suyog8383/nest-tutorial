import { z } from 'zod';
import { pageSchema } from '../common/page.js';
import { textSchema } from '../common/text.schema.js';

export const listRestaurantsSchema = pageSchema.extend({
  city: textSchema(100).optional(),
});

/** What an admin looks through. */
export const reviewListSchema = pageSchema.extend({
  status: z.enum(['pending', 'approved']).default('pending'),
});

/** Bodies are strict: sending `status` or `ownerId` answers 400. */
export const createRestaurantSchema = z.strictObject({
  name: textSchema(100),
  city: textSchema(100),
});

export const createDishSchema = z.strictObject({
  name: textSchema(100),
  /** Whole paise, at most ₹1,00,000. */
  pricePaise: z.number().int().min(1).max(10_000_000),
  isAvailable: z.boolean().optional(),
  /** How many are left. Null, or leaving it out, means no limit. */
  quantity: z.number().int().min(0).max(10_000).nullable().optional(),
});

const notEmpty = (body: object) => Object.keys(body).length > 0;

export const updateRestaurantSchema = createRestaurantSchema
  .partial()
  .refine(notEmpty, 'send at least one field');

export const updateDishSchema = createDishSchema
  .partial()
  .refine(notEmpty, 'send at least one field');

export type ListRestaurants = z.infer<typeof listRestaurantsSchema>;
export type ReviewList = z.infer<typeof reviewListSchema>;
export type CreateRestaurant = z.infer<typeof createRestaurantSchema>;
export type UpdateRestaurant = z.infer<typeof updateRestaurantSchema>;
export type CreateDish = z.infer<typeof createDishSchema>;
export type UpdateDish = z.infer<typeof updateDishSchema>;
