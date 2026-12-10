import pg from "pg";
import { config } from "./config.js";

export const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 });

// With per-user filters, a plain HNSW scan can stop before it finds enough of this
// user's rows. Iterative scans keep searching until the LIMIT is filled (pgvector >= 0.8).
pool.on("connect", (client) => {
  client.query("SET hnsw.iterative_scan = 'relaxed_order'").catch(() => {});
});

export async function query<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) {
  return pool.query<T>(text, params);
}

export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** pgvector literal for a JS number array. */
export function toVector(values: number[]): string {
  return `[${values.join(",")}]`;
}
