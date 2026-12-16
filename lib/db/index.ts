import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

let pool: Pool | undefined;
let database: NodePgDatabase<typeof schema> | undefined;

export function getDb() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL fehlt. Für Cloud-Zugriffe wird eine gepoolte PostgreSQL-URL benötigt.");
  if (!pool) {
    pool = new Pool({ connectionString, max: 10, idleTimeoutMillis: 30_000 });
    database = drizzle(pool, { schema });
  }
  return database!;
}
