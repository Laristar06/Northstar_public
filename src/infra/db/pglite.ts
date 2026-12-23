import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import path from "node:path";
import * as schema from "./schema";
import type { Db } from "./client";

/**
 * Postgres embutido para testes de integração e desenvolvimento local sem Neon.
 * Aplica as mesmas migrações versionadas (inclusive os triggers de garantia).
 */
export async function openPglite(dataDir?: string): Promise<Db> {
  const client = new PGlite(dataDir);
  const database = drizzle({ client, schema });
  await migrate(database, { migrationsFolder: path.join(process.cwd(), "src/infra/db/migrations") });
  return database as unknown as Db;
}
