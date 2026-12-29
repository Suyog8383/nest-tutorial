import { z } from 'zod';
import { textSchema } from '../common/text.schema.js';

/** An id from the URL. The maximum is PostgreSQL's largest `integer`. */
export const idSchema = z.coerce.number().int().min(1).max(2_147_483_647);

export const pageSchema = z.object({
  /** The last id of the previous page. */
  after: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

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
});

const notEmpty = (body: object) => Object.keys(body).length > 0;

export const updateRestaurantSchema = createRestaurantSchema
  .partial()
  .refine(notEmpty, 'send at least one field');

export const updateDishSchema = createDishSchema
  .partial()
  .refine(notEmpty, 'send at least one field');

export type PageQuery = z.infer<typeof pageSchema>;
export type ListRestaurants = z.infer<typeof listRestaurantsSchema>;
export type ReviewList = z.infer<typeof reviewListSchema>;
export type CreateRestaurant = z.infer<typeof createRestaurantSchema>;
export type UpdateRestaurant = z.infer<typeof updateRestaurantSchema>;
export type CreateDish = z.infer<typeof createDishSchema>;
export type UpdateDish = z.infer<typeof updateDishSchema>;
