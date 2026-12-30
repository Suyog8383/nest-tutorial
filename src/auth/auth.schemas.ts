import { z } from 'zod';
import { textSchema } from '../common/text.schema.js';

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email());

export const signUpSchema = z
  .strictObject({
    email: emailSchema,
    /** Never trimmed: spaces are part of the password. */
    password: z.string().min(12).max(128),
    name: textSchema(100),
    /** Not `admin`: admins only come from the seed script. */
    role: z
      .enum(['customer', 'restaurant_owner', 'driver'])
      .default('customer'),
  })
  .meta({
    example: {
      email: 'asha@example.com',
      password: 'at least 12 characters',
      name: 'Asha',
      role: 'customer',
    },
  });

/** No length rule for the password: login only compares it. */
export const loginSchema = z
  .strictObject({
    email: emailSchema,
    password: z.string().min(1).max(128),
  })
  .meta({
    example: {
      email: 'customer@example.com',
      password: 'example password',
    },
  });

export const refreshTokenSchema = z.strictObject({
  refreshToken: z.string().min(1).max(200),
});

export const tokenPairSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  /** Seconds until the access token expires. */
  expiresIn: z.int().meta({ example: 900 }),
});

export type Login = z.infer<typeof loginSchema>;
export type RefreshToken = z.infer<typeof refreshTokenSchema>;
export type SignUp = z.infer<typeof signUpSchema>;
