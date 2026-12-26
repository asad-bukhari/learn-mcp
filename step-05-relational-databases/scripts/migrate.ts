import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const MIGRATION_FILE = /^\d{4}_[a-z0-9_]+\.sql$/;
const LOCK_KEY = "learn-mcp-schema-migrations";

/**
 * Applies numbered .sql files in order and records each one in schema_migrations.
 * Each file runs in its own transaction, and a checksum prevents editing a file
 * that has already been applied.
 */
export async function runMigrations(
  client: Client,
  directory: string,
): Promise<string[]> {
  const files = (await readdir(directory)).filter((name) => MIGRATION_FILE.test(name)).sort();
  const appliedNow: string[] = [];

  await client.query("select pg_advisory_lock(hashtext($1::text))", [LOCK_KEY]);
  try {
    await client.query(`
      create table if not exists schema_migrations (
        name text primary key,
        checksum text not null,
        applied_at timestamptz not null default now()
      )
    `);

    for (const name of files) {
      const sql = await readFile(join(directory, name), "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const existing = await client.query<{ checksum: string }>(
        "select checksum from schema_migrations where name = $1",
        [name],
      );

      if (existing.rowCount && existing.rowCount > 0) {
        if (existing.rows[0].checksum !== checksum) {
          throw new Error(
            `Migration ${name} has already been applied but its contents changed. Never edit an applied migration; add a new numbered file.`,
          );
        }
        continue;
      }

      await client.query("begin");
      try {
        await client.query(sql);
        await client.query(
          "insert into schema_migrations (name, checksum) values ($1, $2)",
          [name, checksum],
        );
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Migration ${name} failed and was rolled back: ${message}`, {
          cause: error,
        });
      }

      appliedNow.push(name);
      console.log(`Applied ${name}`);
    }
  } finally {
    await client.query("select pg_advisory_unlock(hashtext($1::text))", [LOCK_KEY]);
  }

  return appliedNow;
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is not set. Add your Neon connection string to .dev.vars (never commit it) and try again.",
    );
  }

  const migrationsDir = resolve(process.cwd(), "db/migrations");
  const client = new Client({ connectionString: databaseUrl });
  client.on("error", (error) => console.error("Migration client error:", error.message));

  await client.connect();
  try {
    const applied = await runMigrations(client, migrationsDir);
    console.log(
      applied.length === 0
        ? "No pending migrations."
        : `Applied ${applied.length} migration(s).`,
    );
  } finally {
    await client.end().catch((error: unknown) => {
      console.error("Migration client close error:", error);
    });
  }
}

const isMain = process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
