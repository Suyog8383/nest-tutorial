/** Whether a query failed because a unique value is already taken. */
export function isUniqueViolation(error: unknown): boolean {
  // Drizzle wraps PostgreSQL's error, which carries the code, in `cause`.
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && 'code' in cause && cause.code === '23505';
}
