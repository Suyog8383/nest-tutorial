import { z } from 'zod';

/** An id from the URL. The maximum is PostgreSQL's largest `integer`. */
export const idSchema = z.coerce.number().int().min(1).max(2_147_483_647);

/** The query of every list. */
export const pageSchema = z.object({
  /** The last id of the previous page. */
  after: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/** One page of a list. `nextCursor` is null on the last page. */
export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({
    items: z.array(item),
    nextCursor: z.int().positive().nullable(),
  });

export type PageQuery = z.infer<typeof pageSchema>;
export type Page<T> = { items: T[]; nextCursor: number | null };

/** Takes one row more than `limit`: that row tells us there is a next page. */
export function toPage<T extends { id: number }>(
  rows: T[],
  limit: number,
): Page<T> {
  const items = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
}
