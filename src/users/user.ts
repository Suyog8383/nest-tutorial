import { z } from 'zod';
import { userRole } from '../db/schema.js';

/** An account, without its password hash. */
export const userSchema = z.object({
  id: z.int().positive(),
  email: z.string(),
  name: z.string(),
  role: z.enum(userRole.enumValues),
});

export type User = z.infer<typeof userSchema>;
