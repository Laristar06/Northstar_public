import { and, asc, desc, eq, inArray, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import { entry, ledgerAccount, person, posting, userSettings } from "@/infra/db/schema";
import { personSummary, surplusReleasesDue } from "@/domain/people/people";
import { settlement, surplusRelease } from "@/domain/ledger/entries";
import { cycleOf } from "@/domain/dates/cycles";
import { isLocalDate } from "@/domain/dates/dates";
import { audit, cycleForEntry, ownAccount, systemAccount, todayOf, UseCaseError, lockOwner, type Ctx, type Q } from "./ctx";
import { insertEntry } from "./persist";
import { openCycle } from "./entries";
import { categoryByName, INCOME_FAMILY } from "./setup";

/** Movimentos do caixa do familiar: + entrou dinheiro dele, − saiu. */
async function relativeMovements(q: Q, ownerId: string, accountId: string) {
  const rows = await q
    .select({ date: entry.date, amount: posting.amountCents, kind: entry.kind, description: entry.description, entryId: entry.id })
    .from(posting)
    .innerJoin(entry, eq(entry.id, posting.entryId))
    .where(and(eq(posting.ledgerAccountId, accountId), eq(posting.ownerId, ownerId), eq(entry.status, "confirmed"), isNull(entry.deletedAt)))
    .orderBy(asc(entry.date), asc(entry.createdAt));
  return rows.map((r) => ({ ...r, amountCents: -r.amount }));
}

/**
 * Liberação automática da sobra: roda pela rotina diária e na abertura do app.
 * Idempotente: só libera dias anteriores a hoje que terminaram com saldo positivo.
 */
export async function runSurplusRelease(ctx: Ctx) {
  const today = todayOf(ctx);
  return ctx.db.transaction(async (tx) => {
    await lockOwner(tx, ctx.ownerId);
    const relativeCash = await systemAccount(tx, ctx.ownerId, "third_party_cash");
    const due = surplusReleasesDue(await relativeMovements(tx, ctx.ownerId, relativeCash.id), today);
    const income = await categoryByName(tx, ctx.ownerId, "income", INCOME_FAMILY);
    let released = 0;
    for (const d of due) {
      const c = await cycleForEntry(tx, ctx.ownerId, d.date, false);
      if (c.status === "closed") continue;
      await insertEntry(tx, ctx.ownerId, { date: d.date, cycleId: c.id, description: "Sobra do caixa do familiar", source: "generated" }, surplusRelease({ thirdPartyAccountId: relativeCash.id, incomeCategoryId: income.id, amountCents: d.amountCents }));
      released += d.amountCents;
    }
    await tx.update(userSettings).set({ lastSurplusCheck: today }).where(eq(userSettings.ownerId, ctx.ownerId));
    return { releasedCents: released, count: due.length };
  });
}

/** Botão "liberar sobra agora". */
export async function releaseSurplusNow(ctx: Ctx) {
  const today = todayOf(ctx);
  return ctx.db.transaction(async (tx) => {
    await lockOwner(tx, ctx.ownerId);
    const relativeCash = await systemAccount(tx, ctx.ownerId, "third_party_cash");
    const balance = (await relativeMovements(tx, ctx.ownerId, relativeCash.id)).reduce((a, m) => a + m.amountCents, 0);
    if (balance <= 0) throw new UseCaseError("O caixa do familiar está zerado");
    const income = await categoryByName(tx, ctx.ownerId, "income", INCOME_FAMILY);
    const c = await openCycle(tx, ctx.ownerId, today);
    const id = await insertEntry(tx, ctx.ownerId, { date: today, cycleId: c.id, description: "Sobra do caixa do familiar (liberada agora)" }, surplusRelease({ thirdPartyAccountId: relativeCash.id, incomeCategoryId: income.id, amountCents: balance }));
    await audit(tx, ctx.ownerId, "entry", id, "surplus_now", null, { balance });
    return { releasedCents: balance };
  });
}

export async function relativeSummary(ctx: Ctx) {
  const relativeCash = await systemAccount(ctx.db, ctx.ownerId, "third_party_cash");
  const [p] = relativeCash.personId ? await ctx.db.select().from(person).where(eq(person.id, relativeCash.personId)) : [];
  const moves = await relativeMovements(ctx.db, ctx.ownerId, relativeCash.id);
  return {
    name: p?.name ?? "Familiar",
    balanceCents: moves.reduce((a, m) => a + m.amountCents, 0),
    history: moves.slice(-50).reverse(),
  };
}

/** Itens do parceiro (RN-10): pendentes item a item + compensação do ciclo. */
export async function partnerView(ctx: Ctx, cycleStart?: string) {
  const today = todayOf(ctx);
  const partner = await systemAccount(ctx.db, ctx.ownerId, "person_balance");
  const [p] = partner.personId ? await ctx.db.select().from(person).where(eq(person.id, partner.personId)) : [];
  const cycle = cycleOf(cycleStart ?? today);
  const rows = await ctx.db
    .select({ id: posting.id, date: entry.date, amountCents: posting.amountCents, settleMode: posting.settleMode, settledBy: posting.settledByEntryId, description: entry.description, kind: entry.kind })
    .from(posting)
    .innerJoin(entry, eq(entry.id, posting.entryId))
    .where(and(eq(posting.ledgerAccountId, partner.id), eq(entry.status, "confirmed"), isNull(entry.deletedAt), lte(entry.date, today)))
    .orderBy(desc(entry.date));
  const items = rows.map((r) => ({ id: r.id, date: r.date, amountCents: r.amountCents, settleMode: r.kind === "settlement" ? null : r.settleMode, settled: r.settledBy !== null || r.kind === "settlement", description: r.description }));
  const summary = personSummary(items, cycle);
  // compras parceladas compartilhadas ainda por vir
  const upcoming = await ctx.db
    .select({ date: entry.date, description: entry.description, amountCents: posting.amountCents })
    .from(posting)
    .innerJoin(entry, eq(entry.id, posting.entryId))
    .where(and(eq(posting.ledgerAccountId, partner.id), eq(entry.status, "planned"), isNull(entry.deletedAt)))
    .orderBy(asc(entry.date))
    .limit(24);
  return { name: p?.name ?? "Parceiro", cycle, accountId: partner.id, ...summary, upcoming };
}

export const settleInput = z.object({
  date: z.string().refine(isLocalDate),
  accountId: z.string().uuid(),
  /** Itens específicos (modo item) ou todos os itens do ciclo (modo ciclo). */
  postingIds: z.array(z.string().uuid()).max(200).optional(),
  cycleStart: z.string().refine(isLocalDate).optional(),
});

/** Registra o acerto e quita os itens correspondentes (RN-10). */
export async function settlePartner(ctx: Ctx, raw: z.input<typeof settleInput>) {
  const v = settleInput.parse(raw);
  return ctx.db.transaction(async (tx) => {
    await lockOwner(tx, ctx.ownerId);
    const acc = await ownAccount(tx, ctx.ownerId, v.accountId, ["bank", "cash"]);
    const partner = await systemAccount(tx, ctx.ownerId, "person_balance");
    let targets: Array<{ id: string; amountCents: number }>;
    if (v.postingIds?.length) {
      targets = await tx
        .select({ id: posting.id, amountCents: posting.amountCents })
        .from(posting)
        .innerJoin(entry, eq(entry.id, posting.entryId))
        .where(and(inArray(posting.id, v.postingIds), eq(posting.ledgerAccountId, partner.id), eq(posting.ownerId, ctx.ownerId), isNull(posting.settledByEntryId), eq(entry.status, "confirmed"), isNull(entry.deletedAt)));
      if (targets.length !== v.postingIds.length) throw new UseCaseError("Item inválido ou já acertado");
    } else {
      const c = cycleOf(v.cycleStart ?? todayOf(ctx));
      const rows = await tx
        .select({ id: posting.id, amountCents: posting.amountCents, date: entry.date })
        .from(posting)
        .innerJoin(entry, eq(entry.id, posting.entryId))
        .where(and(eq(posting.ledgerAccountId, partner.id), eq(posting.ownerId, ctx.ownerId), eq(posting.settleMode, "cycle"), isNull(posting.settledByEntryId), eq(entry.status, "confirmed"), isNull(entry.deletedAt)));
      targets = rows.filter((r) => r.date >= c.start && r.date <= c.end);
    }
    const net = targets.reduce((a, t) => a + t.amountCents, 0);
    if (net === 0 || !targets.length) throw new UseCaseError("Nada a acertar");
    const c = await openCycle(tx, ctx.ownerId, v.date);
    const entryId = await insertEntry(
      tx,
      ctx.ownerId,
      { date: v.date, cycleId: c.id, description: net > 0 ? `Acerto: ${(await partnerName(tx, partner.personId))} pagou` : `Acerto: você pagou ${(await partnerName(tx, partner.personId))}` },
      settlement({ personAccountId: partner.id, accountId: acc.id, amountCents: Math.abs(net), direction: net > 0 ? "receive" : "pay" }),
    );
    await tx.update(posting).set({ settledByEntryId: entryId }).where(inArray(posting.id, targets.map((t) => t.id)));
    await audit(tx, ctx.ownerId, "entry", entryId, "settle", null, { postings: targets.map((t) => t.id), net });
    return { entryId, netCents: net };
  });
}

async function partnerName(q: Q, personId: string | null) {
  if (!personId) return "Parceiro";
  const [p] = await q.select({ name: person.name }).from(person).where(eq(person.id, personId));
  return p?.name ?? "Parceiro";
}

export async function listPeople(ctx: Ctx) {
  const rows = await ctx.db.select().from(person).where(eq(person.ownerId, ctx.ownerId)).orderBy(asc(person.createdAt));
  const accounts = await ctx.db.select({ id: ledgerAccount.id, personId: ledgerAccount.personId, subtype: ledgerAccount.subtype }).from(ledgerAccount).where(eq(ledgerAccount.ownerId, ctx.ownerId));
  return rows.map((p) => ({ ...p, accountIds: accounts.filter((a) => a.personId === p.id).map((a) => a.id) }));
}

export async function renamePerson(ctx: Ctx, raw: { personId: string; name: string }) {
  const v = z.object({ personId: z.string().uuid(), name: z.string().trim().min(1).max(60) }).parse(raw);
  await ctx.db.update(person).set({ name: v.name }).where(and(eq(person.id, v.personId), eq(person.ownerId, ctx.ownerId)));
}
