import { Policy } from '@nestjs/authorization';
import type { User } from '../users/user.js';

/**
 * Which role may do what. Whose order it is gets checked in the query, so
 * somebody else's answers 404, like a missing one.
 */
@Policy()
export class OrderPolicy {
  order(user: User | null): boolean {
    return user?.role === 'customer';
  }

  handle(user: User | null): boolean {
    return user?.role === 'restaurant_owner';
  }

  manageAll(user: User | null): boolean {
    return user?.role === 'admin';
  }
}
