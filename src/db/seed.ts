import { createClient } from '@keyv/redis';
import { PasswordHasher } from '@nestjs/authentication';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { envSchema } from '../config/env.js';
import type { User } from '../users/user.js';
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
} from './schema.js';
import { assertLocal } from './seed-guard.js';

/** For every example account. Safe only because the seed refuses remote databases. */
const EXAMPLE_PASSWORD = 'local-dev-password';

const ACCOUNTS: Omit<User, 'id'>[] = [
  { email: 'admin@example.com', name: 'Asha Admin', role: 'admin' },
  {
    email: 'owner1@example.com',
    name: 'Omkar Owner',
    role: 'restaurant_owner',
  },
  {
    email: 'owner2@example.com',
    name: 'Omana Owner',
    role: 'restaurant_owner',
  },
  { email: 'customer@example.com', name: 'Chitra Customer', role: 'customer' },
  { email: 'driver@example.com', name: 'Dev Driver', role: 'driver' },
];

const MENU = [
  { name: 'Butter Naan', pricePaise: 4500 },
  { name: 'Masala Dosa', pricePaise: 9900 },
  { name: 'Paneer Tikka', pricePaise: 22900 },
  { name: 'Veg Biryani', pricePaise: 24900, quantity: 20 },
  { name: 'Mango Kulfi', pricePaise: 8000, quantity: 0 },
];

/** Deletes everything, then adds the same example data every time. */
async function seed(databaseUrl: string, redisUrl: string): Promise<void> {
  assertLocal(databaseUrl);
  assertLocal(redisUrl);
  const passwordHash = await new PasswordHasher().hash(EXAMPLE_PASSWORD);
  // Connects first: without Redis, nothing is deleted at all.
  const redis = createClient({
    url: redisUrl,
    socket: { reconnectStrategy: false },
  });
  redis.on('error', () => {}); // connect() fails with the same error
  await redis.connect();
  const db = drizzle(databaseUrl);
  try {
    await db.transaction(async (tx) => {
      await tx.execute(
        // Ids start again from 1, so nothing that names an old id may stay.
        sql`truncate ${devices}, ${idempotencyKeys}, ${payments}, ${orderItems}, ${orders}, ${dishes}, ${restaurants}, ${refreshTokens}, ${users}, nest_outbox.messages, nest_outbox.dead_letters, nest_outbox.inbox restart identity`,
      );

      const [, owner1, owner2, customer] = await tx
        .insert(users)
        .values(ACCOUNTS.map((account) => ({ ...account, passwordHash })))
        .returning({ id: users.id });

      const approved = (city: string, count: number, ownerId: number) =>
        Array.from({ length: count }, (_, i) => ({
          ownerId,
          city,
          name: `${city} Kitchen ${i + 1}`,
          status: 'approved' as const,
        }));

      const added = await tx
        .insert(restaurants)
        .values([
          ...approved('Pune', 15, owner1.id),
          ...approved('Mumbai', 10, owner2.id),
          { ownerId: owner1.id, city: 'Pune', name: 'Pune Pending Kitchen' },
        ])
        .returning({ id: restaurants.id });

      const [naan] = await tx
        .insert(dishes)
        .values(
          added.flatMap(({ id }) =>
            MENU.map((dish) => ({ ...dish, restaurantId: id })),
          ),
        )
        .returning();

      // Two Butter Naan from the first restaurant, at three points in time.
      const addedOrders = await tx
        .insert(orders)
        .values(
          (['paid', 'accepted', 'ready'] as const).map((status) => ({
            customerId: customer.id,
            restaurantId: naan.restaurantId,
            status,
            totalPaise: naan.pricePaise * 2,
            deliveryAddress: '1 Example Street, Pune',
          })),
        )
        .returning({ id: orders.id, totalPaise: orders.totalPaise });
      await tx.insert(orderItems).values(
        addedOrders.map(({ id }) => ({
          orderId: id,
          dishId: naan.id,
          name: naan.name,
          pricePaise: naan.pricePaise,
          quantity: 2,
          tookStock: false,
        })),
      );
      // The fake provider doesn't know these payments, so it refuses to refund
      // them: an example for GET /admin/failed-refunds.
      await tx.insert(payments).values(
        addedOrders.map(({ id, totalPaise }) => ({
          orderId: id,
          providerPaymentId: `pay_example_${id}`,
          amountPaise: totalPaise,
          status: 'succeeded' as const,
        })),
      );
    });

    // Cached menus, waiting emails and pushes name old ids too.
    for (const pattern of ['menu:*', 'bull:emails:*', 'bull:push:*']) {
      const keys = await redis.keys(pattern);
      if (keys.length > 0) await redis.unlink(keys);
    }
  } finally {
    await redis.close();
    await db.$client.end();
  }
}

if (process.env.ALLOW_DB_RESET !== 'true') {
  console.error('Refusing to delete data: ALLOW_DB_RESET is not "true".');
  process.exitCode = 1;
} else {
  const { DATABASE_URL, REDIS_URL } = envSchema.parse(process.env);
  await seed(DATABASE_URL, REDIS_URL);
  console.log('Seeded example data.');
}
