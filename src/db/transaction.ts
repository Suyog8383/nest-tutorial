import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

/** An open transaction. A method that takes one must send every query to it. */
export type Tx = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0];
