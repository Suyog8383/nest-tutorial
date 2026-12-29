import type { users } from '../db/schema.js';

/** An account, without its password hash. */
export type User = Pick<
  typeof users.$inferSelect,
  'id' | 'email' | 'name' | 'role'
>;
