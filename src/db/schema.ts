import type { IdempotencyStoredPayload } from '@nestjs/idempotency';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  json,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const userRole = pgEnum('user_role', [
  'customer',
  'restaurant_owner',
  'driver',
  'admin',
]);

export const restaurantStatus = pgEnum('restaurant_status', [
  'pending',
  'approved',
]);

export const orderStatus = pgEnum('order_status', [
  'pending_payment',
  'paid',
  'accepted',
  'rejected',
  'ready',
  'picked_up',
  'delivered',
  'cancelled',
]);

export const paymentStatus = pgEnum('payment_status', [
  'succeeded',
  'refund_pending',
  'refunded',
]);

export const users = pgTable(
  'users',
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    email: text().notNull().unique(),
    name: text().notNull(),
    role: userRole().notNull(),
    /** Null means this account can't log in with a password. */
    passwordHash: text('password_hash'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  // Without this, A@x.com and a@x.com could be two accounts.
  (t) => [check('users_email_lowercase', sql`${t.email} = lower(${t.email})`)],
);

export const restaurants = pgTable(
  'restaurants',
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    ownerId: integer('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    name: text().notNull(),
    city: text().notNull(),
    status: restaurantStatus().notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // Serves GET /me/restaurants: one owner's, in id order.
    index('restaurants_owner_id_idx').on(t.ownerId, t.id),
    // Serves GET /restaurants?city=: approved ones in a city, in id order.
    index('restaurants_approved_city_idx')
      .on(sql`lower(${t.city})`, t.id)
      .where(sql`${t.status} = 'approved'`),
  ],
);

export const dishes = pgTable(
  'dishes',
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    restaurantId: integer('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    /** Whole paise: 24900 is ₹249.00. */
    pricePaise: integer('price_paise').notNull(),
    isAvailable: boolean('is_available').notNull().default(true),
    /** How many are left. Null means no limit. */
    quantity: integer(),
    /** The name of the photo's file in S3. Not the address: that can change. */
    photoKey: text('photo_key'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('dishes_restaurant_name_unique').on(t.restaurantId, t.name),
    check('dishes_price_positive', sql`${t.pricePaise} > 0`),
    check('dishes_quantity_not_negative', sql`${t.quantity} >= 0`),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    customerId: integer('customer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    restaurantId: integer('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict' }),
    /** Null until a driver claims the order. */
    driverId: integer('driver_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    status: orderStatus().notNull().default('pending_payment'),
    /** Whole paise. A big order doesn't fit in an integer. */
    totalPaise: bigint('total_paise', { mode: 'number' }).notNull(),
    deliveryAddress: text('delivery_address').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    statusChangedAt: timestamp('status_changed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** When admins were told that no driver takes it. Null: not yet. */
    driverAlertAt: timestamp('driver_alert_at', { withTimezone: true }),
  },
  (t) => [
    check('orders_total_positive', sql`${t.totalPaise} > 0`),
    // Each serves one person's list, in id order.
    index('orders_customer_id_idx').on(t.customerId, t.id),
    index('orders_restaurant_status_idx').on(t.restaurantId, t.status, t.id),
    index('orders_driver_id_idx').on(t.driverId, t.id),
    // Serves GET /deliveries/available: longest waiting first.
    index('orders_available_idx')
      .on(t.statusChangedAt, t.id)
      .where(sql`${t.status} = 'ready' and ${t.driverId} is null`),
    // Serves the job that ends late orders. A new order's status_changed_at is
    // when it was placed.
    index('orders_late_idx')
      .on(t.status, t.statusChangedAt)
      .where(sql`${t.status} in ('pending_payment', 'paid')`),
    // A driver carries one order at a time.
    uniqueIndex('orders_one_active_per_driver')
      .on(t.driverId)
      .where(sql`${t.status} in ('ready', 'picked_up')`),
  ],
);

/** What was ordered. Name and price are copies: the menu may change later. */
export const orderItems = pgTable(
  'order_items',
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    /** Null when the dish was deleted after it was ordered. */
    dishId: integer('dish_id').references(() => dishes.id, {
      onDelete: 'set null',
    }),
    name: text().notNull(),
    pricePaise: integer('price_paise').notNull(),
    quantity: integer().notNull(),
    /** True when the dish was limited, so cancelling returns only what was taken. */
    tookStock: boolean('took_stock').notNull(),
  },
  (t) => [
    check('order_items_quantity_positive', sql`${t.quantity} > 0`),
    index('order_items_order_id_idx').on(t.orderId),
    index('order_items_dish_id_idx').on(t.dishId),
  ],
);

/**
 * Money we received. A payment that can't pay for its order is saved too, so
 * it can be refunded: that's why one order may have several.
 */
export const payments = pgTable(
  'payments',
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    /** Unique, so one payment can't be saved twice. */
    providerPaymentId: text('provider_payment_id').notNull().unique(),
    /** Whole paise. */
    amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
    status: paymentStatus().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
  },
  (t) => [
    check('payments_amount_positive', sql`${t.amountPaise} > 0`),
    index('payments_order_id_idx').on(t.orderId),
  ],
);

/** A phone or browser that gets pushes. */
export const devices = pgTable(
  'devices',
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    /** Who is logged in on it now. */
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Its address at Firebase. Unique, so a device has one user. Secret. */
    token: text().notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('devices_user_id_idx').on(t.userId)],
);

/**
 * One row per refresh token. A login and every token that replaces its first
 * one form a "family", so a stolen token can end the whole login.
 */
export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    /** SHA-256 of the token, never the token itself. */
    id: text().primaryKey(),
    familyId: text('family_id').notNull(),
    /** Text because @nestjs/authentication treats user ids as text. */
    userId: text('user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    familyExpiresAt: timestamp('family_expires_at', {
      withTimezone: true,
    }).notNull(),
    /** Set once: a used token that comes back means somebody copied it. */
    usedAt: timestamp('used_at', { withTimezone: true }),
    revoked: boolean().notNull().default(false),
    claims: jsonb().$type<Record<string, unknown>>(),
  },
  (t) => [
    index('refresh_tokens_family_id_idx').on(t.familyId),
    index('refresh_tokens_user_id_idx').on(t.userId),
    index('refresh_tokens_family_expires_at_idx').on(t.familyExpiresAt),
  ],
);

/**
 * One row per `Idempotency-Key` a client sent: a lock while the request runs,
 * then its answer. An expired row counts as free.
 */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    /** SHA-256 of the key: a long key doesn't fit in an index. */
    keyHash: text('key_hash').primaryKey(),
    /** The user's id and the key the client sent. */
    key: text().notNull(),
    /** A hash of the request, to notice another request with the same key. */
    fingerprint: text().notNull(),
    /** Which try holds the lock. Null when there is an answer. */
    owner: text(),
    /** `json`, because `jsonb` refuses the character U+0000. */
    response: json().$type<IdempotencyStoredPayload>(),
    /** Epoch milliseconds. */
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
  },
  (t) => [index('idempotency_keys_expires_at_idx').on(t.expiresAt)],
);
