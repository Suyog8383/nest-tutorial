import { z } from 'zod';
import { textSchema } from '../common/text.schema.js';

const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

export const signUpSchema = z.strictObject({
  email: emailSchema,
  /** Never trimmed: spaces are part of the password. */
  password: z.string().min(12).max(128),
  name: textSchema(100),
  /** Not `admin`: admins only come from the seed script. */
  role: z.enum(['customer', 'restaurant_owner', 'driver']).default('customer'),
});

export type SignUp = z.infer<typeof signUpSchema>;
