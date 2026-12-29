import { z } from 'zod';

/** Text typed by a person: trimmed, not empty, at most `max` characters. */
export const textSchema = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    // PostgreSQL text can't hold this character; the query would fail.
    .refine((s) => !s.includes('\0'), 'must not contain a NUL character');
