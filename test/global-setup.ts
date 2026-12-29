import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { TEST_DATABASE_URL } from './support/test-database-url.js';

/** Runs once before all e2e tests: brings the test database up to date. */
export default async function setup() {
  const db = drizzle(TEST_DATABASE_URL);
  try {
    await migrate(db, { migrationsFolder: './drizzle' });
  } finally {
    await db.$client.end();
  }
}
