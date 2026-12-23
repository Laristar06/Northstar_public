import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Db } from "@/infra/db/client";
import { rateLimit } from "@/infra/db/schema";

/**
 * Limite de tentativas para ações que conferem a senha fora do roteador do Better Auth
 * (auditoria nº 2: `auth.api.*` chamado do servidor não passa pelo limitador HTTP).
 * Usa a mesma tabela `rate_limit`, com chave própria. Atômico (um único UPSERT).
 */
export async function allowAttempt(db: Db, key: string, max = 5, windowMs = 15 * 60_000): Promise<boolean> {
  const now = Date.now();
  const [row] = await db
    .insert(rateLimit)
    .values({ id: randomUUID(), key, count: 1, lastRequest: now })
    .onConflictDoUpdate({
      target: rateLimit.key,
      set: {
        count: sql`case when ${rateLimit.lastRequest} < ${now - windowMs} then 1 else ${rateLimit.count} + 1 end`,
        lastRequest: now,
      },
    })
    .returning({ count: rateLimit.count });
  return (row?.count ?? 1) <= max;
}
