import { Client } from "pg";

export type SalesDbEnv = {
  DATABASE_URL: string;
};

/**
 * Opens one short-lived Postgres client for a unit of work and always closes it.
 * Tools call this instead of handling connection strings or clients themselves.
 */
export async function withSalesDb<T>(
  env: SalesDbEnv,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  if (!env.DATABASE_URL) {
    throw new Error(
      "DATABASE_URL is not set. Add it to .dev.vars locally and as a Worker secret when deployed.",
    );
  }

  const client = new Client({ connectionString: env.DATABASE_URL });
  // A dropped idle connection emits 'error'. Without a listener it becomes an
  // unhandled error, so log it and let the caller's work fail normally.
  client.on("error", (error) => console.error("Neon client error:", error.message));

  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch((error: unknown) => {
      console.error("Neon client close error:", error);
    });
  }
}
