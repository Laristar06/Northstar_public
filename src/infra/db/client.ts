import "server-only";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";

/**
 * Acesso ao banco.
 * - Produção: driver WebSocket (Pool) do Neon — suporta transações interativas, necessárias
 *   para os eventos de partidas dobradas (Σ = 0 verificado no commit).
 * - Desenvolvimento local sem Neon: `DATABASE_URL=pglite://<pasta>` usa um Postgres embutido
 *   (PGlite). Proibido em produção.
 * Criado sob demanda para que o build não exija DATABASE_URL.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Db = PgDatabase<PgQueryResultHKT, typeof schema, any>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

// Uma instância por processo. Em desenvolvimento o Next carrega módulos de servidor mais de
// uma vez (rotas × páginas); guardar no globalThis evita abrir dois PGlite na mesma pasta.
const g = globalThis as typeof globalThis & { __northstarDb?: Promise<Db> };

async function create(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL não configurada");
  if (url.startsWith("pglite://")) {
    if (process.env.NODE_ENV === "production") throw new Error("PGlite não é permitido em produção");
    const { openPglite } = await import("./pglite");
    return openPglite(url.slice("pglite://".length) || undefined);
  }
  const { Pool } = await import("@neondatabase/serverless");
  const { drizzle } = await import("drizzle-orm/neon-serverless");
  return drizzle({ client: new Pool({ connectionString: url }), schema }) as unknown as Db;
}

export function db(): Promise<Db> {
  g.__northstarDb ??= create();
  return g.__northstarDb;
}
