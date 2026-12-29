import { z } from 'zod';
import { textSchema } from '../common/text.schema.js';

/** An id from the URL. The maximum is PostgreSQL's largest `integer`. */
export const idSchema = z.coerce.number().int().min(1).max(2_147_483_647);

export const listRestaurantsSchema = z.object({
  city: textSchema(100).optional(),
  /** The last id of the previous page. */
  after: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export type ListRestaurants = z.infer<typeof listRestaurantsSchema>;
