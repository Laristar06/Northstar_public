import { and, asc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { entry, envelope, envelopeAmount, envelopeCategory, ledgerAccount, posting } from "@/infra/db/schema";
import { envelopeRemaining } from "@/domain/planning/envelopes";
import { cycleOf } from "@/domain/dates/cycles";
import { isLocalDate } from "@/domain/dates/dates";
import { audit, ownAccount, todayOf, UseCaseError, type Ctx } from "./ctx";

/** Envelopes (RN-12). */
const date = z.string().refine(isLocalDate);

export const envelopeInput = z.object({
  name: z.string().trim().min(1).max(60),
  accountId: z.string().uuid().nullable().optional(),
  categoryIds: z.array(z.string().uuid()).min(1, "Vincule ao menos uma categoria").max(30),
  amountCents: z.number().int().min(0).max(100_000_000),
  startedOn: date,
});

export async function createEnvelope(ctx: Ctx, raw: z.input<typeof envelopeInput>) {
  const v = envelopeInput.parse(raw);
  return ctx.db.transaction(async (tx) => {
    if (v.accountId) await ownAccount(tx, ctx.ownerId, v.accountId, ["bank"]);
    for (const c of v.categoryIds) {
      const acc = await ownAccount(tx, ctx.ownerId, c, ["category"]);
      if (acc.kind !== "expense") throw new UseCaseError("Envelopes usam categorias de despesa");
    }
    const start = cycleOf(v.startedOn).start;
    const [row] = await tx.insert(envelope).values({ ownerId: ctx.ownerId, name: v.name, accountId: v.accountId ?? null, startedOn: start }).returning({ id: envelope.id });
    await tx.insert(envelopeCategory).values(v.categoryIds.map((c) => ({ envelopeId: row!.id, categoryAccountId: c })));
    await tx.insert(envelopeAmount).values({ envelopeId: row!.id, effectiveFrom: start, amountCents: v.amountCents });
    await audit(tx, ctx.ownerId, "envelope", row!.id, "create", null, v);
    return row!.id;
  });
}

/** Novo valor a partir de um ciclo, sem mudar o histórico. */
export async function setEnvelopeAmount(ctx: Ctx, raw: { envelopeId: string; amountCents: number; fromCycleStart: string }) {
  const v = z.object({ envelopeId: z.string().uuid(), amountCents: z.number().int().min(0).max(100_000_000), fromCycleStart: date }).parse(raw);
  return ctx.db.transaction(async (tx) => {
    const [env] = await tx.select().from(envelope).where(and(eq(envelope.id, v.envelopeId), eq(envelope.ownerId, ctx.ownerId)));
    if (!env) throw new UseCaseError("Envelope não encontrado", "NOT_FOUND");
    const from = cycleOf(v.fromCycleStart).start;
    await tx
      .insert(envelopeAmount)
      .values({ envelopeId: env.id, effectiveFrom: from, amountCents: v.amountCents })
      .onConflictDoUpdate({ target: [envelopeAmount.envelopeId, envelopeAmount.effectiveFrom], set: { amountCents: v.amountCents } });
    await audit(tx, ctx.ownerId, "envelope", env.id, "amount", null, v);
  });
}

export async function archiveEnvelope(ctx: Ctx, envelopeId: string) {
  await ctx.db.update(envelope).set({ archived: true }).where(and(eq(envelope.id, z.string().uuid().parse(envelopeId)), eq(envelope.ownerId, ctx.ownerId)));
}

export type EnvelopeView = {
  id: string;
  name: string;
  currentAmountCents: number;
  remainingCents: number;
  spentThisCycleCents: number;
  categories: string[];
};

export async function envelopeStatus(ctx: Ctx): Promise<EnvelopeView[]> {
  const today = todayOf(ctx);
  const cycle = cycleOf(today);
  const envs = await ctx.db.select().from(envelope).where(and(eq(envelope.ownerId, ctx.ownerId), eq(envelope.archived, false))).orderBy(asc(envelope.name));
  if (!envs.length) return [];
  const links = await ctx.db
    .select({ envelopeId: envelopeCategory.envelopeId, categoryId: envelopeCategory.categoryAccountId, name: ledgerAccount.name })
    .from(envelopeCategory)
    .innerJoin(ledgerAccount, eq(ledgerAccount.id, envelopeCategory.categoryAccountId))
    .where(inArray(envelopeCategory.envelopeId, envs.map((e) => e.id)));
  const amounts = await ctx.db.select().from(envelopeAmount).where(inArray(envelopeAmount.envelopeId, envs.map((e) => e.id)));
  const out: EnvelopeView[] = [];
  for (const env of envs) {
    const cats = links.filter((l) => l.envelopeId === env.id);
    const catIds = cats.map((c) => c.categoryId);
    const spend = async (from: string) => {
      const [row] = await ctx.db
        .select({ total: sql<string>`coalesce(sum(${posting.amountCents}), 0)` })
        .from(posting)
        .innerJoin(entry, eq(entry.id, posting.entryId))
        .where(and(inArray(posting.ledgerAccountId, catIds), eq(entry.status, "confirmed"), isNull(entry.deletedAt), gte(entry.date, from), lte(entry.date, cycle.end)));
      return Number(row?.total ?? 0);
    };
    const total = await spend(env.startedOn);
    const r = envelopeRemaining({
      startedOn: env.startedOn,
      today,
      amounts: amounts.filter((a) => a.envelopeId === env.id).map((a) => ({ effectiveFrom: a.effectiveFrom, amountCents: a.amountCents })),
      spentCents: total,
    });
    out.push({ id: env.id, name: env.name, currentAmountCents: r.currentAmountCents, remainingCents: r.remainingCents, spentThisCycleCents: await spend(cycle.start), categories: cats.map((c) => c.name) });
  }
  return out;
}
