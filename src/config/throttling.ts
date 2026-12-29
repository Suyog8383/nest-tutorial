import { hours, minutes, normalizeIp } from '@nestjs/throttler';
import type { ThrottlerModuleOptions } from '@nestjs/throttler';
import { emailSchema } from '../auth/auth.schemas.js';

type RequestBody = { body?: { email?: unknown } };

/** The email in the body, cleaned like at login, or '' when there is none. */
function accountEmail({ body }: RequestBody): string {
  // The limits run before validation, so `email` can be anything here.
  return emailSchema.safeParse(body?.email).data ?? '';
}

/**
 * Two counters per route. The counts live in this process's memory: with
 * several app instances they need shared storage, such as Redis.
 */
export const throttling: ThrottlerModuleOptions = [
  // Per IP address, on every route.
  { name: 'default', ttl: minutes(1), limit: 100 },
  // Per email and IP address, when the body names an email. Counting the email
  // alone would let anybody lock somebody else out.
  {
    name: 'account',
    ttl: minutes(15),
    limit: 5,
    skipIf: (context) =>
      !accountEmail(context.switchToHttp().getRequest<RequestBody>()),
    getTracker: (req) =>
      `${accountEmail(req)}|${normalizeIp(req.ip as string)}`,
  },
];

export const loginLimits = {
  default: { limit: 30, ttl: minutes(15) },
  account: { limit: 5, ttl: minutes(15) },
};

export const signUpLimits = { default: { limit: 10, ttl: hours(1) } };
