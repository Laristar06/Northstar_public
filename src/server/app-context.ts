import "server-only";
import { db } from "@/infra/db/client";
import type { Ctx } from "./finance/ctx";
import { ensureSetup } from "./finance/setup";
import { runSurplusRelease } from "./finance/people";
import { generatePlanned } from "./finance/recurrences";
import { settingsOf } from "./finance/ctx";
import { today } from "@/domain/dates/dates";
import { requireUser } from "./session";

/**
 * Contexto de cada página/ação: usuária autenticada com 2FA + banco.
 * Na abertura do dia, recalcula o que a rotina diária deveria ter feito:
 * liberação da sobra do familiar e previstos até o horizonte. Idempotente.
 */
export async function appContext(): Promise<Ctx & { user: Awaited<ReturnType<typeof requireUser>> }> {
  const user = await requireUser();
  const ctx: Ctx = { db: await db(), ownerId: user.id };
  await ensureSetup(ctx);
  const settings = await settingsOf(ctx.db, ctx.ownerId);
  if (settings && settings.lastSurplusCheck !== today()) {
    await runSurplusRelease(ctx);
    await generatePlanned(ctx);
  }
  return { ...ctx, user };
}
