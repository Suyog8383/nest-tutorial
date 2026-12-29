import { z } from 'zod';

/** An id from the URL. The maximum is PostgreSQL's largest `integer`. */
export const idSchema = z.coerce.number().int().min(1).max(2_147_483_647);

export const listRestaurantsSchema = z.object({
  city: z
    .string()
    .trim()
    .min(1)
    .max(100)
    // PostgreSQL text can't hold this character; the query would fail.
    .refine((s) => !s.includes('\0'), 'must not contain a NUL character')
    .optional(),
  /** The last id of the previous page. */
  after: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export type ListRestaurants = z.infer<typeof listRestaurantsSchema>;
