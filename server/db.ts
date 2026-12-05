import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "@shared/schema";

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

const poolMax = Math.max(2, parseInt(process.env.PG_POOL_MAX || "20", 10));
const isPgBouncer = process.env.PGBOUNCER === "true";

// Primary read-write pool (PgBouncer-compatible when PGBOUNCER=true)
const primaryClient = postgres(process.env.DATABASE_URL, {
  max: poolMax,
  idle_timeout: 20,
  connect_timeout: 10,
  prepare: !isPgBouncer,
});

export const db = drizzle(primaryClient, { schema });

export async function closeDb() {
  await primaryClient.end({ timeout: 2 });
}

// Optional Read Replica pool (falls back to primary db when DATABASE_READ_URL is unset)
const readClient = process.env.DATABASE_READ_URL
  ? postgres(process.env.DATABASE_READ_URL, {
      max: poolMax,
      idle_timeout: 20,
      connect_timeout: 10,
      prepare: !isPgBouncer,
    })
  : primaryClient;

export const readDb = drizzle(readClient, { schema });
