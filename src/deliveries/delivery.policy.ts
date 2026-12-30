import { Policy } from '@nestjs/authorization';
import type { User } from '../users/user.js';

@Policy()
export class DeliveryPolicy {
  deliver(user: User | null): boolean {
    return user?.role === 'driver';
  }
}
