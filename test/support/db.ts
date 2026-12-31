import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  devices,
  dishes,
  idempotencyKeys,
  orderItems,
  orders,
  payments,
  refreshTokens,
  restaurants,
  users,
} from '../../src/db/schema.js';
import { emptyRedis } from './redis.js';
import type { User } from '../../src/users/user.js';
import { TEST_DATABASE_URL } from './test-database-url.js';

export function openTestDb() {
  return drizzle(TEST_DATABASE_URL);
}

export async function resetDb(db: NodePgDatabase): Promise<void> {
  await db.execute(
    sql`truncate ${devices}, ${idempotencyKeys}, ${payments}, ${orderItems}, ${orders}, ${dishes}, ${restaurants}, ${refreshTokens}, ${users}, nest_outbox.messages, nest_outbox.dead_letters, nest_outbox.inbox restart identity`,
  );
  await emptyRedis();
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

export async function addOrder(
  db: NodePgDatabase,
  {
    items = [{}],
    ...order
  }: {
    customerId: number;
    restaurantId: number;
    status?: (typeof orders.$inferInsert)['status'];
    driverId?: number;
    items?: Partial<Omit<typeof orderItems.$inferInsert, 'orderId'>>[];
  },
): Promise<number> {
  const lines = items.map((item) => ({
    name: 'Biryani',
    pricePaise: 24900,
    quantity: 1,
    tookStock: false,
    ...item,
  }));
  const [row] = await db
    .insert(orders)
    .values({
      ...order,
      deliveryAddress: '1 Test Street',
      totalPaise: lines.reduce((sum, l) => sum + l.pricePaise * l.quantity, 0),
    })
    .returning({ id: orders.id });
  await db
    .insert(orderItems)
    .values(lines.map((line) => ({ ...line, orderId: row.id })));
  return row.id;
}

export async function addPayment(
  db: NodePgDatabase,
  values: {
    orderId: number;
    amountPaise?: number;
    status?: (typeof payments.$inferInsert)['status'];
    providerPaymentId?: string;
  },
): Promise<number> {
  const [row] = await db
    .insert(payments)
    .values({
      amountPaise: 24900,
      status: 'succeeded',
      providerPaymentId: `pay_${randomUUID()}`,
      ...values,
    })
    .returning({ id: payments.id });
  return row.id;
}
