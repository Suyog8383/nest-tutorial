import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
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
