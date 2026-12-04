import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join, resolve } from "path";
import pg from "pg";
import { applyCurrentStandards, readCurrentStandards } from "./current-standards.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function readSeedSql() {
  return readFileSync(join(__dirname, "..", "drizzle", "seed.sql"), "utf-8");
}

async function executeSql(client, sql) {
  if (typeof client.exec === "function") {
    await client.exec(sql);
    return;
  }
  await client.query(sql);
}

// Caller owns the transaction. The seed and catalog assemble a fresh snapshot
// in temporary tables so the old unversioned write paths stay blocked.
export async function applySeedAndCurrentStandards(client, current = readCurrentStandards()) {
  await client.query("LOCK TABLE public.standard_editions IN SHARE ROW EXCLUSIVE MODE");
  const { rows: [{ populated }] } = await client.query(
    "SELECT EXISTS (SELECT 1 FROM public.standard_editions) AS populated",
  );
  if (populated) return { meets: 0, standards: 0, skipped: true };

  await executeSql(client, `
    CREATE TEMP TABLE meets (LIKE public.meets INCLUDING ALL) ON COMMIT DROP;
    CREATE TEMP TABLE standards (LIKE public.standards INCLUDING ALL) ON COMMIT DROP;
    CREATE TEMP TABLE sources (LIKE public.sources INCLUDING ALL) ON COMMIT DROP;
    SET LOCAL search_path = pg_temp, public;
  `);
  await executeSql(client, readSeedSql());
  const counts = await applyCurrentStandards(client, current);
  await client.query("SELECT public.bootstrap_standard_editions('pg_temp.meets', 'pg_temp.standards', 'pg_temp.sources', 'bootstrap')");
  return counts;
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL is not set");
    process.exit(1);
  }

  const pool = new pg.Pool({ connectionString: databaseUrl });

  try {
    const current = readCurrentStandards();
    console.log("Checking whether the database needs its initial standards snapshot...");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const updated = await applySeedAndCurrentStandards(client, current);
      await client.query("COMMIT");
      if (updated.skipped) {
        console.log("Existing editions left untouched. Use the standards revision service for updates.");
      } else {
        console.log(`Initial official standards: ${updated.meets} meets / ${updated.standards} rows.`);
      }
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    console.log("Seed complete.");
  } catch (err) {
    console.error("Seed failed:", err);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

const isEntryPoint = process.argv[1] !== undefined
  && fileURLToPath(import.meta.url) === resolve(process.argv[1]);

if (isEntryPoint) {
  main();
}
