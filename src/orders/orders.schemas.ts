import { z } from 'zod';
import { pageSchema } from '../common/page.js';
import { textSchema } from '../common/text.schema.js';
import { orderStatus } from '../db/schema.js';
import { restaurantSummarySchema } from '../restaurants/restaurants.responses.js';

/** An id in a body: a number that fits PostgreSQL's `integer`. */
const bodyId = z.int32().positive();

/** No prices here: the client says what, the database says how much. */
export const placeOrderSchema = z.strictObject({
  restaurantId: bodyId,
  items: z
    .array(
      z.strictObject({
        dishId: bodyId,
        quantity: z.int().min(1).max(20),
      }),
    )
    .min(1)
    .max(50)
    .refine(
      (items) => new Set(items.map((i) => i.dishId)).size === items.length,
      'list each dish once and use quantity',
    ),
  deliveryAddress: textSchema(300),
});

export const orderSchema = z.object({
  id: z.int().positive(),
  restaurant: restaurantSummarySchema,
  status: z.enum(orderStatus.enumValues),
  items: z.array(
    z.object({
      /** Null when the dish was deleted after it was ordered. */
      dishId: z.int().positive().nullable(),
      name: z.string(),
      /** Whole paise, for one piece, when it was ordered. */
      pricePaise: z.int().positive().meta({ example: 24900 }),
      quantity: z.int().positive(),
    }),
  ),
  totalPaise: z.int().positive().meta({ example: 49800 }),
  deliveryAddress: z.string(),
  createdAt: z.iso.datetime(),
});

/** What an admin sees: also who is involved, and since when. */
export const adminOrderSchema = orderSchema.extend({
  customerId: z.int().positive(),
  /** Null until a driver claims the order. */
  driverId: z.int().positive().nullable(),
  statusChangedAt: z.iso.datetime(),
});

/** What the restaurant sees: it cooks, so it doesn't need the address. */
export const restaurantOrderSchema = orderSchema.omit({
  deliveryAddress: true,
});

/** Unpaid orders are not the restaurant's business yet. */
export const listRestaurantOrdersSchema = pageSchema.extend({
  status: z
    .enum(orderStatus.enumValues)
    .exclude(['pending_payment'])
    .default('paid'),
});

export const listAllOrdersSchema = pageSchema.extend({
  status: z.enum(orderStatus.enumValues).optional(),
});

export type PlaceOrder = z.infer<typeof placeOrderSchema>;
export type Order = z.infer<typeof orderSchema>;
export type AdminOrder = z.infer<typeof adminOrderSchema>;
export type RestaurantOrder = z.infer<typeof restaurantOrderSchema>;
export type ListRestaurantOrders = z.infer<typeof listRestaurantOrdersSchema>;
export type ListAllOrders = z.infer<typeof listAllOrdersSchema>;
export type OrderStatus = Order['status'];
