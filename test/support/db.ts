import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  dishes,
  refreshTokens,
  restaurants,
  users,
} from '../../src/db/schema.js';
import type { User } from '../../src/users/user.js';
import { TEST_DATABASE_URL } from './test-database-url.js';

export function openTestDb() {
  return drizzle(TEST_DATABASE_URL);
}

export async function resetDb(db: NodePgDatabase): Promise<void> {
  await db.execute(
    sql`truncate ${dishes}, ${restaurants}, ${refreshTokens}, ${users} restart identity`,
  );
}

export async function addOwner(
  db: NodePgDatabase,
  email = 'owner@example.com',
): Promise<number> {
  const [row] = await db
    .insert(users)
    .values({ email, name: 'Test Owner', role: 'restaurant_owner' })
    .returning({ id: users.id });
  return row.id;
}

export async function addUser(
  db: NodePgDatabase,
  values: { email?: string; role?: User['role'] } = {},
): Promise<number> {
  const [row] = await db
    .insert(users)
    .values({
      email: 'user@example.com',
      name: 'Test User',
      role: 'customer',
      ...values,
    })
    .returning({ id: users.id });
  return row.id;
}

export async function addRestaurant(
  db: NodePgDatabase,
  values: {
    ownerId: number;
    name?: string;
    city?: string;
    status?: 'pending' | 'approved';
  },
): Promise<number> {
  const [row] = await db
    .insert(restaurants)
    .values({
      name: 'Test Kitchen',
      city: 'Pune',
      status: 'approved',
      ...values,
    })
    .returning({ id: restaurants.id });
  return row.id;
}

export async function addDish(
  db: NodePgDatabase,
  values: {
    restaurantId: number;
    name?: string;
    pricePaise?: number;
    isAvailable?: boolean;
    quantity?: number | null;
  },
): Promise<number> {
  const [row] = await db
    .insert(dishes)
    .values({ name: 'Biryani', pricePaise: 24900, ...values })
    .returning({ id: dishes.id });
  return row.id;
}
