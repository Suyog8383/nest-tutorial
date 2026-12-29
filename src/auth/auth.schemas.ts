import { z } from 'zod';
import { textSchema } from '../common/text.schema.js';

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email());

export const signUpSchema = z.strictObject({
  email: emailSchema,
  /** Never trimmed: spaces are part of the password. */
  password: z.string().min(12).max(128),
  name: textSchema(100),
  /** Not `admin`: admins only come from the seed script. */
  role: z.enum(['customer', 'restaurant_owner', 'driver']).default('customer'),
});

/** No length rule for the password: login only compares it. */
export const loginSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1).max(128),
});

export const refreshTokenSchema = z.strictObject({
  refreshToken: z.string().min(1).max(200),
});

export type Login = z.infer<typeof loginSchema>;
export type RefreshToken = z.infer<typeof refreshTokenSchema>;
export type SignUp = z.infer<typeof signUpSchema>;
