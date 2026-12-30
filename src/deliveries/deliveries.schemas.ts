import { z } from 'zod';
import { pageSchema } from '../common/page.js';
import { textSchema } from '../common/text.schema.js';
import { restaurantSummarySchema } from '../restaurants/restaurants.responses.js';

/** No `after`: orders come and go, so a driver asks again for the top. */
export const listAvailableSchema = pageSchema.omit({ after: true }).extend({
  city: textSchema(100).optional(),
});

/** What every driver sees. The address comes after claiming. */
export const availableOrdersSchema = z.object({
  items: z.array(
    z.object({
      id: z.int().positive(),
      restaurant: restaurantSummarySchema,
      readySince: z.iso.datetime(),
    }),
  ),
});

export type ListAvailable = z.infer<typeof listAvailableSchema>;
export type AvailableOrders = z.infer<typeof availableOrdersSchema>;
