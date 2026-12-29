import { Policy } from '@nestjs/authorization';
import type { User } from '../users/user.js';

/**
 * Which role may do what. Whether a restaurant belongs to the user is checked
 * in the query, so somebody else's answers 404, like a missing one.
 */
@Policy()
export class RestaurantPolicy {
  manageOwn(user: User | null): boolean {
    return user?.role === 'restaurant_owner';
  }

  approve(user: User | null): boolean {
    return user?.role === 'admin';
  }
}
