import { eq } from 'drizzle-orm';
import { dishes, restaurants, users } from '../src/db/schema.js';
import {
  addDish,
  addOwner,
  addRestaurant,
  openTestDb,
  resetDb,
} from './support/db.js';

/** Runs a query that must fail, and returns PostgreSQL's error code. */
async function errorCode(query: PromiseLike<unknown>): Promise<string> {
  try {
    await query;
  } catch (error) {
    // Drizzle wraps the driver's error, so walk down the causes.
    let current = error as { code?: string; cause?: unknown } | undefined;
    while (current) {
      if (current.code) return current.code;
      current = current.cause as typeof current;
    }
    throw error;
  }
  throw new Error('Expected the database to refuse this');
}

describe('Database rules', () => {
  const db = openTestDb();

  beforeEach(() => resetDb(db));
  afterAll(() => db.$client.end());

  it('refuses a duplicate email', async () => {
    await addOwner(db, 'a@example.com');
    expect(await errorCode(addOwner(db, 'a@example.com'))).toBe('23505');
  });

  it('refuses an email with capital letters', async () => {
    expect(await errorCode(addOwner(db, 'A@example.com'))).toBe('23514');
  });

  it('refuses a restaurant whose owner does not exist', async () => {
    expect(await errorCode(addRestaurant(db, { ownerId: 999 }))).toBe('23503');
  });

  it('refuses a dish with price 0', async () => {
    const restaurantId = await addRestaurant(db, {
      ownerId: await addOwner(db),
    });
    expect(await errorCode(addDish(db, { restaurantId, pricePaise: 0 }))).toBe(
      '23514',
    );
  });

  it('refuses a quantity below 0', async () => {
    const restaurantId = await addRestaurant(db, {
      ownerId: await addOwner(db),
    });
    expect(await errorCode(addDish(db, { restaurantId, quantity: -1 }))).toBe(
      '23514',
    );
  });

  it('refuses two dishes with one name in a restaurant', async () => {
    const restaurantId = await addRestaurant(db, {
      ownerId: await addOwner(db),
    });
    await addDish(db, { restaurantId, name: 'Dosa' });
    expect(await errorCode(addDish(db, { restaurantId, name: 'Dosa' }))).toBe(
      '23505',
    );
  });

  it('deletes the dishes when their restaurant is deleted', async () => {
    const restaurantId = await addRestaurant(db, {
      ownerId: await addOwner(db),
    });
    await addDish(db, { restaurantId });
    await db.delete(restaurants).where(eq(restaurants.id, restaurantId));
    expect(await db.$count(dishes)).toBe(0);
  });

  it('refuses to delete a user who owns a restaurant', async () => {
    const ownerId = await addOwner(db);
    await addRestaurant(db, { ownerId });
    expect(['23001', '23503']).toContain(
      await errorCode(db.delete(users).where(eq(users.id, ownerId))),
    );
  });
});
