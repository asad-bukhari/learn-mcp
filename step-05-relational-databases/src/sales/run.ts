import type { Client } from "pg";

export type SalesRow = Record<string, unknown>;

export type SalesQueryResult = {
  columns: string[];
  rows: SalesRow[];
};

/**
 * Runs one of the fixed SQL statements from questions.ts. The only value ever
 * passed to Postgres is the verified company id as $1.
 */
export async function runFixedQuery(
  client: Client,
  sql: string,
  orgId: string,
): Promise<SalesQueryResult> {
  const result = await client.query<SalesRow>(sql, [orgId]);
  return {
    columns: result.fields.map((field) => field.name),
    rows: result.rows,
  };
}
