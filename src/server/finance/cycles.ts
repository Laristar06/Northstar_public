import { and, asc, eq, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import { cycle, entry } from "@/infra/db/schema";
import { cycleOf, previousCycle } from "@/domain/dates/cycles";
import { compare, parts } from "@/domain/dates/dates";
import { audit, ensureCycle, todayOf, UseCaseError, type Ctx } from "./ctx";

/**
 * Fechar e reabrir ciclo (RN-03). Fechar congela valores, datas e exclusões
 * (garantido por trigger no banco). Reabrir exige motivo e fica na auditoria.
 */
export async function closeCycle(ctx: Ctx, raw: { cycleId: string }) {
  const v = z.object({ cycleId: z.string().uuid() }).parse(raw);
  return ctx.db.transaction(async (tx) => {
    const [c] = await tx.select().from(cycle).where(and(eq(cycle.id, v.cycleId), eq(cycle.ownerId, ctx.ownerId)));
    if (!c) throw new UseCaseError("Ciclo não encontrado", "NOT_FOUND");
    if (c.status === "closed") throw new UseCaseError("O ciclo já está fechado");
    if (compare(todayOf(ctx), c.endDate) <= 0) throw new UseCaseError("O ciclo só pode ser fechado depois que terminar");
    const pending = await tx
      .select({ id: entry.id })
      .from(entry)
      .where(and(eq(entry.cycleId, c.id), eq(entry.status, "planned"), isNull(entry.deletedAt)));
    if (pending.length) throw new UseCaseError(`Ainda há ${pending.length} previsto(s) no ciclo: confirme ou descarte antes de fechar`);
    await tx.update(cycle).set({ status: "closed", closedAt: new Date() }).where(eq(cycle.id, c.id));
    await audit(tx, ctx.ownerId, "cycle", c.id, "close", c, { status: "closed" });
  });
}

export async function reopenCycle(ctx: Ctx, raw: { cycleId: string; reason: string }) {
  const v = z.object({ cycleId: z.string().uuid(), reason: z.string().trim().min(3, "Informe o motivo").max(200) }).parse(raw);
  return ctx.db.transaction(async (tx) => {
    const [c] = await tx.select().from(cycle).where(and(eq(cycle.id, v.cycleId), eq(cycle.ownerId, ctx.ownerId)));
    if (!c) throw new UseCaseError("Ciclo não encontrado", "NOT_FOUND");
    if (c.status !== "closed") throw new UseCaseError("O ciclo já está aberto");
    await tx.update(cycle).set({ status: "open", closedAt: null }).where(eq(cycle.id, c.id));
    // Reabrir deve ser precedido de backup — o app registra e a tela pede a exportação.
    await audit(tx, ctx.ownerId, "cycle", c.id, "reopen", c, { status: "open" }, v.reason);
  });
}

export async function listCycles(ctx: Ctx) {
  const today = todayOf(ctx);
  await ensureCycle(ctx.db, ctx.ownerId, cycleOf(today));
  return ctx.db
    .select()
    .from(cycle)
    .where(and(eq(cycle.ownerId, ctx.ownerId), lte(cycle.startDate, today)))
    .orderBy(asc(cycle.startDate));
}

/** Lembrete de fechamento: a partir do dia 10 até o fechamento; sugere fechar até o dia 20. */
export async function closeReminder(ctx: Ctx) {
  const today = todayOf(ctx);
  const prev = previousCycle(cycleOf(today));
  const [c] = await ctx.db.select().from(cycle).where(and(eq(cycle.ownerId, ctx.ownerId), eq(cycle.startDate, prev.start)));
  if (!c || c.status === "closed") return null;
  const hasEntries = await ctx.db.select({ id: entry.id }).from(entry).where(and(eq(entry.cycleId, c.id), isNull(entry.deletedAt))).limit(1);
  if (!hasEntries.length) return null;
  return { cycleId: c.id, start: c.startDate, end: c.endDate, suggested: parts(today).day >= 20 };
}
