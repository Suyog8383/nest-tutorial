import { z } from 'zod';

export const registerDeviceSchema = z.strictObject({
  /** From Firebase, in the app or browser. PostgreSQL can't index long text. */
  token: z
    .string()
    .max(1000)
    .regex(/^[\x21-\x7e]+$/, 'must be letters, digits and signs, no spaces'),
});

/** Without the token: whoever has it can be sent pushes. */
export const deviceSchema = z.object({ id: z.int().positive() });

export type RegisterDevice = z.infer<typeof registerDeviceSchema>;
export type RegisteredDevice = z.infer<typeof deviceSchema>;
