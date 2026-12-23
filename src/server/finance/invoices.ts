import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { cardDetail, cycle, entry, invoice, ledgerAccount, posting } from "@/infra/db/schema";
import { invoiceDates, type CardRules } from "@/domain/cards/invoices";
import type { Calendar } from "@/domain/dates/calendar";
import { addMonths, compare, firstOfMonth, isLocalDate, type LocalDate } from "@/domain/dates/dates";
import { audit, calendarFor, ownAccount, UseCaseError, type Ctx, type Q } from "./ctx";

export type InvoiceRow = typeof invoice.$inferSelect;

export async function cardRules(q: Q, cardAccountId: string): Promise<CardRules & { paymentAccountId: string | null }> {
  const [d] = await q.select().from(cardDetail).where(eq(cardDetail.ledgerAccountId, cardAccountId));
  if (!d) throw new UseCaseError("Cartão sem regras", "NOT_FOUND");
  return {
    dueDay: d.dueDay,
    closingOffset: d.closingOffset,
    closingOffsetUnit: d.closingOffsetUnit,
    dueAdjustment: d.dueAdjustment,
    plannedPaymentRule: d.plannedPaymentRule,
    plannedPaymentDay: d.plannedPaymentDay,
    closingDayGoesToNext: d.closingDayGoesToNext,
    paymentAccountId: d.paymentAccountId,
  };
}

/** Fatura de um mês de referência (cria com as datas estimadas se não existir). */
export async function ensureInvoice(q: Q, ownerId: string, cardAccountId: string, referenceMonth: LocalDate, cal: Calendar, rules?: CardRules): Promise<InvoiceRow> {
  const ref = firstOfMonth(referenceMonth);
  const [found] = await q.select().from(invoice).where(and(eq(invoice.cardAccountId, cardAccountId), eq(invoice.referenceMonth, ref)));
  if (found) return found;
  const r = rules ?? (await cardRules(q, cardAccountId));
  const d = invoiceDates(r, ref, cal);
  const [created] = await q
    .insert(invoice)
    .values({ ownerId, cardAccountId, referenceMonth: ref, closingDateEst: d.closingDate, dueDate: d.dueDate, plannedPaymentDate: d.plannedPaymentDate })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const [again] = await q.select().from(invoice).where(and(eq(invoice.cardAccountId, cardAccountId), eq(invoice.referenceMonth, ref)));
  return again!;
}

const closingOf = (inv: InvoiceRow) => inv.closingDateActual ?? inv.closingDateEst;

function belongs(date: LocalDate, closing: LocalDate, toNext: boolean) {
  const c = compare(date, closing);
  return toNext ? c < 0 : c <= 0;
}

/** Fatura em que uma compra cai, respeitando fechamentos reais já registrados (RN-04). */
export async function invoiceForDate(q: Q, ownerId: string, cardAccountId: string, date: LocalDate, cal?: Calendar): Promise<InvoiceRow> {
  const rules = await cardRules(q, cardAccountId);
  const calendar = cal ?? (await calendarFor(q, ownerId));
  const toNext = rules.closingDayGoesToNext ?? true;
  let ref = addMonths(firstOfMonth(date), -1);
  for (let i = 0; i < 6; i++) {
    const inv = await ensureInvoice(q, ownerId, cardAccountId, ref, calendar, rules);
    if (belongs(date, closingOf(inv), toNext)) {
      // a fatura anterior não pode ter fechado depois da data (ex.: fechamento real tardio)
      return inv;
    }
    ref = addMonths(ref, 1);
  }
  throw new UseCaseError("Não foi possível determinar a fatura");
}

/** Valor em aberto de uma fatura: −Σ lançamentos do cartão com essa fatura (exceto descartados/excluídos). */
export async function invoiceOutstanding(q: Q, invoiceId: string): Promise<number> {
  const [row] = await q
    .select({ total: sql<string>`coalesce(sum(${posting.amountCents}), 0)` })
    .from(posting)
    .innerJoin(entry, eq(entry.id, posting.entryId))
    .where(and(eq(posting.invoiceId, invoiceId), isNull(entry.deletedAt), ne(entry.status, "discarded")));
  return -Number(row?.total ?? 0);
}

export const invoiceDatesInput = z.object({
  invoiceId: z.string().uuid(),
  closingDateActual: z.string().refine(isLocalDate).nullable().optional(),
  dueDate: z.string().refine(isLocalDate).optional(),
  plannedPaymentDate: z.string().refine(isLocalDate).optional(),
  status: z.enum(["open", "closed", "paid"]).optional(),
});

/**
 * Ajuste manual / fatura importada (RN-04: a fatura importada prevalece).
 * Ao mudar o fechamento real, realoca compras entre esta fatura e a seguinte.
 */
export async function updateInvoice(ctx: Ctx, raw: z.input<typeof invoiceDatesInput>) {
  const input = invoiceDatesInput.parse(raw);
  return ctx.db.transaction(async (tx) => {
    const [inv] = await tx.select().from(invoice).where(and(eq(invoice.id, input.invoiceId), eq(invoice.ownerId, ctx.ownerId)));
    if (!inv) throw new UseCaseError("Fatura não encontrada", "NOT_FOUND");
    const patch: Partial<InvoiceRow> = {};
    if (input.closingDateActual !== undefined) patch.closingDateActual = input.closingDateActual;
    if (input.dueDate) patch.dueDate = input.dueDate;
    if (input.plannedPaymentDate) patch.plannedPaymentDate = input.plannedPaymentDate;
    if (input.status) patch.status = input.status;
    const [updated] = await tx.update(invoice).set(patch).where(eq(invoice.id, inv.id)).returning();
    await audit(tx, ctx.ownerId, "invoice", inv.id, "update", inv, updated);
    if (input.closingDateActual !== undefined) await reallocate(tx, ctx.ownerId, updated!);
    return updated!;
  });
}

async function reallocate(tx: Q, ownerId: string, inv: InvoiceRow) {
  const cal = await calendarFor(tx, ownerId);
  const rules = await cardRules(tx, inv.cardAccountId);
  const toNext = rules.closingDayGoesToNext ?? true;
  const next = await ensureInvoice(tx, ownerId, inv.cardAccountId, addMonths(inv.referenceMonth, 1), cal, rules);
  const closing = closingOf(inv);
  // compras (não parcelas geradas) desta fatura e da seguinte, em ciclos abertos
  const rows = await tx
    .select({ postingId: posting.id, invoiceId: posting.invoiceId, date: entry.date })
    .from(posting)
    .innerJoin(entry, eq(entry.id, posting.entryId))
    .innerJoin(cycle, eq(cycle.id, entry.cycleId))
    .where(
      and(
        eq(cycle.status, "open"),
        inArray(posting.invoiceId, [inv.id, next.id]),
        eq(posting.ledgerAccountId, inv.cardAccountId),
        inArray(entry.kind, ["purchase", "refund"]),
        isNull(entry.installmentNumber),
        isNull(entry.deletedAt),
      ),
    );
  for (const r of rows) {
    const target = belongs(r.date, closing, toNext) ? inv.id : next.id;
    if (target !== r.invoiceId) await tx.update(posting).set({ invoiceId: target }).where(eq(posting.id, r.postingId));
  }
}

export async function listInvoices(ctx: Ctx, cardAccountId: string) {
  await ownAccount(ctx.db, ctx.ownerId, cardAccountId, ["credit_card"]);
  const rows = await ctx.db.select().from(invoice).where(and(eq(invoice.cardAccountId, cardAccountId), eq(invoice.ownerId, ctx.ownerId))).orderBy(asc(invoice.referenceMonth));
  const totals = await ctx.db
    .select({ invoiceId: posting.invoiceId, purchases: sql<string>`coalesce(sum(case when ${posting.amountCents} < 0 then -${posting.amountCents} else 0 end), 0)`, total: sql<string>`coalesce(sum(${posting.amountCents}), 0)` })
    .from(posting)
    .innerJoin(entry, eq(entry.id, posting.entryId))
    .where(and(eq(posting.ledgerAccountId, cardAccountId), isNull(entry.deletedAt), ne(entry.status, "discarded")))
    .groupBy(posting.invoiceId);
  const byId = new Map(totals.map((t) => [t.invoiceId, t]));
  return rows
    .map((inv) => ({ ...inv, closingDate: closingOf(inv), chargesCents: Number(byId.get(inv.id)?.purchases ?? 0), outstandingCents: -Number(byId.get(inv.id)?.total ?? 0) }))
    .filter((i) => i.chargesCents > 0 || i.outstandingCents !== 0 || i.status !== "open");
}

/** Faturas com valor a pagar de todos os cartões (para projeção e conciliação). */
export async function openInvoices(q: Q, ownerId: string) {
  const rows = await q
    .select({ inv: invoice, total: sql<string>`coalesce(sum(${posting.amountCents}), 0)` })
    .from(invoice)
    .innerJoin(posting, eq(posting.invoiceId, invoice.id))
    .innerJoin(entry, eq(entry.id, posting.entryId))
    .innerJoin(ledgerAccount, eq(ledgerAccount.id, invoice.cardAccountId))
    .where(and(eq(invoice.ownerId, ownerId), isNull(entry.deletedAt), ne(entry.status, "discarded"), eq(ledgerAccount.archived, false)))
    .groupBy(invoice.id);
  return rows
    .map((r) => ({ ...r.inv, outstandingCents: -Number(r.total) }))
    .filter((r) => r.outstandingCents > 0)
    .sort((a, b) => compare(a.plannedPaymentDate, b.plannedPaymentDate));
}

