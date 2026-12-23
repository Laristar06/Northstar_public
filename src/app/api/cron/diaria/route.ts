import { timingSafeEqual } from "node:crypto";
import { db } from "@/infra/db/client";
import { userSettings } from "@/infra/db/schema";
import { runSurplusRelease } from "@/server/finance/people";
import { generatePlanned } from "@/server/finance/recurrences";

/**
 * Rotina diária: libera a sobra do caixa do familiar e gera os previstos
 * até o horizonte. Chamada pelo Vercel Cron com "Authorization: Bearer <CRON_SECRET>".
 * Idempotente: a abertura do app refaz o mesmo cálculo se a rotina não tiver rodado.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const got = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  if (!secret || got.length !== expected.length || !timingSafeEqual(Buffer.from(got), Buffer.from(expected))) {
    return new Response("Não autorizado", { status: 401 });
  }
  const database = await db();
  const owners = await database.select({ ownerId: userSettings.ownerId }).from(userSettings);
  let released = 0;
  let failed = 0;
  for (const { ownerId } of owners) {
    const ctx = { db: database, ownerId };
    try {
      released += (await runSurplusRelease(ctx)).releasedCents;
      await generatePlanned(ctx);
    } catch (e) {
      failed++;
      console.error("[northstar] rotina diária falhou para uma dona", (e as Error)?.name, (e as { code?: string })?.code);
    }
  }
  return Response.json({ owners: owners.length, failed, releasedCents: released }, { status: failed ? 500 : 200 });
}
