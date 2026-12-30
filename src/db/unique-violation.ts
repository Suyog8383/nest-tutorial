/**
 * Whether a query failed because a unique value is already taken. Name the
 * constraint when the query could break more than one.
 */
export function isUniqueViolation(
  error: unknown,
  constraint?: string,
): boolean {
  // Drizzle wraps PostgreSQL's error, which carries the code, in `cause`.
  const cause = error instanceof Error ? error.cause : undefined;
  if (!(cause instanceof Error && 'code' in cause && cause.code === '23505')) {
    return false;
  }
  return (
    constraint === undefined ||
    ('constraint' in cause && cause.constraint === constraint)
  );
}
