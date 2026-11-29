import { Pool, type QueryResultRow } from "pg";

let pool: Pool | null = null;

/** The shared connection pool. Created on first use so builds do not need a database. */
export function db(): Pool {
  if (pool === null) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is not set");
    pool = new Pool({ connectionString, max: 5 });
  }
  return pool;
}

/**
 * Run one query and return its rows.
 *
 * text: the SQL, with $1-style placeholders.
 * params: the values for the placeholders.
 */
export async function query<T extends QueryResultRow>(text: string, params: readonly unknown[] = []): Promise<T[]> {
  const result = await db().query<T>(text, params as unknown[]);
  return result.rows;
}
