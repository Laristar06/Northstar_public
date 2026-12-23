import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { cycle, entry, importLine, installmentPlan, invoice, ledgerAccount, posting } from "@/infra/db/schema";
import * as L from "@/domain/ledger/entries";
import { cardInstallments, otherPersonInstallments } from "@/domain/ledger/installments";
import { cycleOf } from "@/domain/dates/cycles";
import { isLocalDate, type LocalDate } from "@/domain/dates/dates";
import { audit, calendarFor, cycleForEntry, ensureCycle, ownAccount, settingsOf, systemAccount, UseCaseError, type Ctx, type Q } from "./ctx";
import { insertEntry } from "./persist";
import { cardRules, ensureInvoice, invoiceForDate } from "./invoices";
import { categoryByName, INCOME_FAMILY } from "./setup";

const date = z.string().refine(isLocalDate, "Data inválida");
const amount = z.number().int().positive("Valor deve ser positivo").max(100_000_000_00);
const id = z.string().uuid();
const text = z.string().trim().min(1, "Informe a descrição").max(140);
const notes = z.string().trim().max(500).optional().nullable();
const split = z.object({ myPercent: z.number().min(0).max(100).default(50), settleMode: z.enum(["item", "cycle"]) });

export const entryInput = z.discriminatedUnion("type", [
  z.object({ type: z.literal("expense"), date, description: text, notes, categoryId: id, amountCents: amount, sourceId: id, split: split.optional().nullable(), installments: z.number().int().min(1).max(72).default(1) }),
  z.object({ type: z.literal("expense_by_partner"), date, description: text, notes, categoryId: id, amountCents: amount, split, installments: z.number().int().min(1).max(72).default(1) }),
  z.object({ type: z.literal("income"), date, description: text, notes, categoryId: id, amountCents: amount, accountId: id, isSalary: z.boolean().default(false) }),
  z.object({ type: z.literal("transfer"), date, description: text.default("Transferência"), notes, amountCents: amount, fromId: id, toId: id }),
  z.object({ type: z.literal("card_payment"), date, description: text.default("Pagamento de fatura"), notes, amountCents: amount, fromId: id, invoiceId: id }),
  z.object({ type: z.literal("refund"), date, description: text.default("Estorno"), notes, amountCents: amount, originalEntryId: id }),
  z.object({ type: z.literal("relative_in"), date, description: text.default("Entrada do familiar"), notes, amountCents: amount, accountId: id, myIncomeCents: z.number().int().min(0).optional() }),
  z.object({ type: z.literal("relative_out"), date, description: text, notes, amountCents: amount, accountId: id }),
  z.object({ type: z.literal("relative_return"), date, description: text.default("Devolução ao caixa do familiar"), notes, amountCents: amount }),
  z.object({ type: z.literal("settlement"), date, description: text.default("Acerto"), notes, amountCents: amount, accountId: id, direction: z.enum(["receive", "pay"]) }),
]);
export type EntryInput = z.input<typeof entryInput>;

async function partnerAccount(q: Q, ownerId: string) {
  return systemAccount(q, ownerId, "person_balance");
}

async function category(q: Q, ownerId: string, categoryId: string, kind: "expense" | "income") {
  const acc = await ownAccount(q, ownerId, categoryId, ["category"]);
  if (acc.kind !== kind) throw new UseCaseError(kind === "expense" ? "Escolha uma categoria de despesa" : "Escolha uma categoria de receita");
  if (!acc.parentId) throw new UseCaseError("Escolha uma subcategoria");
  return acc;
}

/** Cria uma movimentação a partir da linguagem da usuária ("gastei", "recebi"…). Retorna os ids criados. */
export async function createEntry(ctx: Ctx, raw: EntryInput, opts: { source?: "manual" | "import"; status?: "planned" | "confirmed" } = {}): Promise<string[]> {
  const input = entryInput.parse(raw);
  return ctx.db.transaction((tx) => createEntryTx(tx, ctx.ownerId, input, opts));
}

export async function createEntryTx(tx: Q, ownerId: string, input: z.infer<typeof entryInput>, opts: { source?: "manual" | "import"; status?: "planned" | "confirmed" } = {}): Promise<string[]> {
  const source = opts.source ?? "manual";
  const status = opts.status ?? "confirmed";
  const meta = async (d: LocalDate, isSalary = false) => ({ date: d, cycleId: (await openCycle(tx, ownerId, d, isSalary)).id, description: input.description, notes: input.notes ?? null, source, status, isSalary });

  switch (input.type) {
    case "expense": {
      const cat = await category(tx, ownerId, input.categoryId, "expense");
      const src = await ownAccount(tx, ownerId, input.sourceId, ["bank", "cash", "credit_card", "investment"]);
      const splitArg = input.split ? { personAccountId: (await partnerAccount(tx, ownerId)).id, myPercent: input.split.myPercent, settleMode: input.split.settleMode } : null;
      if (src.subtype !== "credit_card") {
        if (input.installments > 1) throw new UseCaseError("Parcelamento só no cartão");
        return [await insertEntry(tx, ownerId, await meta(input.date), L.purchase({ categoryId: cat.id, from: { accountId: src.id }, totalCents: input.amountCents, split: splitArg }))];
      }
      const cal = await calendarFor(tx, ownerId);
      if (input.installments === 1) {
        const inv = await invoiceForDate(tx, ownerId, src.id, input.date, cal);
        return [await insertEntry(tx, ownerId, await meta(input.date), L.purchase({ categoryId: cat.id, from: { accountId: src.id, invoiceId: inv.id }, totalCents: input.amountCents, split: splitArg }))];
      }
      const rules = await cardRules(tx, src.id);
      const first = await invoiceForDate(tx, ownerId, src.id, input.date, cal);
      const [plan] = await tx
        .insert(installmentPlan)
        .values({ ownerId, description: input.description, purchaseDate: input.date, totalCents: input.amountCents, installments: input.installments, cardAccountId: src.id, categoryAccountId: cat.id, splitTemplate: splitArg })
        .returning({ id: installmentPlan.id });
      const schedule = cardInstallments(rules, input.date, input.amountCents, input.installments, cal);
      const ids: string[] = [];
      for (const part of schedule) {
        const inv = part.number === 1 ? first : await ensureInvoice(tx, ownerId, src.id, part.invoice!.referenceMonth, cal, rules);
        const m = await meta(part.date);
        ids.push(
          await insertEntry(
            tx,
            ownerId,
            { ...m, description: `${input.description} (${part.number}/${input.installments})`, status: part.number === 1 ? status : "planned", source: part.number === 1 ? source : "generated", installmentPlanId: plan!.id, installmentNumber: part.number },
            L.purchase({ categoryId: cat.id, from: { accountId: src.id, invoiceId: inv.id }, totalCents: part.amountCents, split: splitArg }),
          ),
        );
      }
      return ids;
    }
    case "expense_by_partner": {
      const cat = await category(tx, ownerId, input.categoryId, "expense");
      const partner = await partnerAccount(tx, ownerId);
      const splitArg = { personAccountId: partner.id, myPercent: input.split.myPercent, settleMode: input.split.settleMode };
      let planId: string | null = null;
      if (input.installments > 1) {
        const [plan] = await tx
          .insert(installmentPlan)
          .values({ ownerId, description: input.description, purchaseDate: input.date, totalCents: input.amountCents, installments: input.installments, paidByPersonId: partner.personId, categoryAccountId: cat.id, splitTemplate: splitArg })
          .returning({ id: installmentPlan.id });
        planId = plan!.id;
      }
      const ids: string[] = [];
      for (const part of otherPersonInstallments(input.date, input.amountCents, input.installments)) {
        const m = await meta(part.date);
        ids.push(
          await insertEntry(
            tx,
            ownerId,
            {
              ...m,
              description: input.installments > 1 ? `${input.description} (${part.number}/${input.installments})` : input.description,
              status: part.number === 1 ? status : "planned",
              source: part.number === 1 ? source : "generated",
              installmentPlanId: planId,
              installmentNumber: planId ? part.number : null,
            },
            L.purchasePaidByOther({ categoryId: cat.id, totalCents: part.amountCents, split: splitArg }),
          ),
        );
      }
      return ids;
    }
    case "income": {
      const cat = await category(tx, ownerId, input.categoryId, "income");
      const acc = await ownAccount(tx, ownerId, input.accountId, ["bank", "cash", "investment"]);
      return [await insertEntry(tx, ownerId, await meta(input.date, input.isSalary), L.income({ accountId: acc.id, categoryId: cat.id, amountCents: input.amountCents }))];
    }
    case "transfer": {
      const from = await ownAccount(tx, ownerId, input.fromId, ["bank", "cash", "investment"]);
      const to = await ownAccount(tx, ownerId, input.toId, ["bank", "cash", "investment"]);
      return [await insertEntry(tx, ownerId, await meta(input.date), L.transfer({ fromAccountId: from.id, toAccountId: to.id, amountCents: input.amountCents }))];
    }
    case "card_payment": {
      const from = await ownAccount(tx, ownerId, input.fromId, ["bank", "cash"]);
      const inv = await ownInvoice(tx, ownerId, input.invoiceId);
      return [await insertEntry(tx, ownerId, await meta(input.date), L.cardPayment({ fromAccountId: from.id, cardAccountId: inv.cardAccountId, invoiceId: inv.id, amountCents: input.amountCents }))];
    }
    case "refund":
      return [await createRefund(tx, ownerId, input, source)];
    case "relative_in": {
      const acc = await ownAccount(tx, ownerId, input.accountId, ["bank", "cash"]);
      const relativeCash = await systemAccount(tx, ownerId, "third_party_cash");
      const income = await categoryByName(tx, ownerId, "income", INCOME_FAMILY);
      const settings = await settingsOf(tx, ownerId);
      const mine = input.myIncomeCents ?? settings?.relativeIncomeCents ?? 0;
      return [await insertEntry(tx, ownerId, await meta(input.date), L.thirdPartyIn({ accountId: acc.id, totalCents: input.amountCents, myIncomeCents: mine, incomeCategoryId: income.id, thirdPartyAccountId: relativeCash.id }))];
    }
    case "relative_out": {
      const acc = await ownAccount(tx, ownerId, input.accountId, ["bank", "cash"]);
      const relativeCash = await systemAccount(tx, ownerId, "third_party_cash");
      return [await insertEntry(tx, ownerId, await meta(input.date), L.thirdPartyOut({ thirdPartyAccountId: relativeCash.id, fromAccountId: acc.id, amountCents: input.amountCents }))];
    }
    case "relative_return": {
      // Ajuste manual do risco aceito na RN-09: devolve ao caixa um valor liberado como sobra.
      const relativeCash = await systemAccount(tx, ownerId, "third_party_cash");
      const income = await categoryByName(tx, ownerId, "income", INCOME_FAMILY);
      return [await insertEntry(tx, ownerId, await meta(input.date), L.adjustment([{ accountId: income.id, amountCents: input.amountCents }, { accountId: relativeCash.id, amountCents: -input.amountCents }]))];
    }
    case "settlement": {
      const acc = await ownAccount(tx, ownerId, input.accountId, ["bank", "cash"]);
      const partner = await partnerAccount(tx, ownerId);
      return [await insertEntry(tx, ownerId, await meta(input.date), L.settlement({ personAccountId: partner.id, accountId: acc.id, amountCents: input.amountCents, direction: input.direction }))];
    }
  }
}

/** Ciclo da data — recusa ciclo fechado com mensagem clara (RN-03). */
export async function openCycle(q: Q, ownerId: string, d: LocalDate, isSalary = false) {
  const c = await cycleForEntry(q, ownerId, d, isSalary);
  if (c.status === "closed") throw new UseCaseError("Esse ciclo está fechado. Reabra o ciclo para lançar nele.", "CLOSED");
  return c;
}

async function ownInvoice(q: Q, ownerId: string, invoiceId: string) {
  const [inv] = await q.select().from(invoice).where(and(eq(invoice.id, invoiceId), eq(invoice.ownerId, ownerId)));
  if (!inv) throw new UseCaseError("Fatura não encontrada", "NOT_FOUND");
  return inv;
}

async function postingsOf(q: Q, entryId: string) {
  return q.select().from(posting).where(eq(posting.entryId, entryId)).orderBy(asc(posting.id));
}

export async function ownEntry(q: Q, ownerId: string, entryId: string) {
  const [e] = await q.select().from(entry).where(and(eq(entry.id, entryId), eq(entry.ownerId, ownerId), isNull(entry.deletedAt)));
  if (!e) throw new UseCaseError("Movimentação não encontrada", "NOT_FOUND");
  return e;
}

/**
 * Estorno (RN-08): vinculado à compra; entra no ciclo em que acontece; parcial limitado;
 * em compra parcelada cancela as parcelas futuras e credita as já cobradas.
 */
async function createRefund(tx: Q, ownerId: string, input: Extract<z.infer<typeof entryInput>, { type: "refund" }>, source: "manual" | "import") {
  const original = await ownEntry(tx, ownerId, input.originalEntryId);
  if (original.kind !== "purchase") throw new UseCaseError("Só compras podem ser estornadas");
  const c = await openCycle(tx, ownerId, input.date);
  const accounts = await tx.select().from(ledgerAccount).where(eq(ledgerAccount.ownerId, ownerId));
  const subtypeOf = new Map(accounts.map((a) => [a.id, a.subtype]));

  let basePostings: L.PostingDraft[];
  let alreadyRefunded = 0;
  let planId: string | null = null;
  if (original.installmentPlanId) {
    planId = original.installmentPlanId;
    const parts = await tx
      .select()
      .from(entry)
      .where(and(eq(entry.installmentPlanId, planId), isNull(entry.deletedAt), ne(entry.status, "discarded")));
    const charged = parts.filter((p) => p.status === "confirmed" && p.kind === "purchase");
    const pending = parts.filter((p) => p.status === "planned");
    const chargedPostings = charged.length ? await tx.select().from(posting).where(inArray(posting.entryId, charged.map((p) => p.id))) : [];
    const byAccount = new Map<string, L.PostingDraft>();
    for (const p of chargedPostings) {
      const prev = byAccount.get(p.ledgerAccountId);
      byAccount.set(p.ledgerAccountId, { accountId: p.ledgerAccountId, amountCents: (prev?.amountCents ?? 0) + p.amountCents, settleMode: p.settleMode });
    }
    basePostings = [...byAccount.values()];
    const refunds = await tx.select({ id: entry.id }).from(entry).where(and(eq(entry.installmentPlanId, planId), eq(entry.kind, "refund"), isNull(entry.deletedAt)));
    if (refunds.length) {
      const rp = await tx.select().from(posting).where(inArray(posting.entryId, refunds.map((r) => r.id)));
      alreadyRefunded = rp.filter((p) => p.amountCents > 0 && subtypeOf.get(p.ledgerAccountId) !== "category" && subtypeOf.get(p.ledgerAccountId) !== "person_balance").reduce((a, p) => a + p.amountCents, 0);
    }
    // parcelas futuras não cobradas: canceladas (RN-08.4)
    if (pending.length) {
      await tx.update(entry).set({ status: "discarded", updatedAt: new Date() }).where(inArray(entry.id, pending.map((p) => p.id)));
      const firstPending = Math.min(...pending.map((p) => p.installmentNumber ?? Infinity));
      await tx.update(installmentPlan).set({ cancelledFromNumber: firstPending }).where(eq(installmentPlan.id, planId));
    }
  } else {
    basePostings = (await postingsOf(tx, original.id)).map((p) => ({ accountId: p.ledgerAccountId, amountCents: p.amountCents, settleMode: p.settleMode }));
    const refunds = await tx.select({ id: entry.id }).from(entry).where(and(eq(entry.refundOfEntryId, original.id), isNull(entry.deletedAt), ne(entry.status, "discarded")));
    if (refunds.length) {
      const rp = await tx.select().from(posting).where(inArray(posting.entryId, refunds.map((r) => r.id)));
      alreadyRefunded = rp.filter((p) => p.amountCents > 0 && subtypeOf.get(p.ledgerAccountId) !== "category" && subtypeOf.get(p.ledgerAccountId) !== "person_balance").reduce((a, p) => a + p.amountCents, 0);
    }
  }
  const sourcePosting = basePostings.find((p) => ["bank", "cash", "credit_card", "investment"].includes(subtypeOf.get(p.accountId) ?? ""));
  if (!sourcePosting) throw new UseCaseError("Compra sem origem de pagamento (paga por outra pessoa): registre como acerto");
  let to: L.Source = { accountId: sourcePosting.accountId };
  if (subtypeOf.get(sourcePosting.accountId) === "credit_card") {
    const inv = await invoiceForDate(tx, ownerId, sourcePosting.accountId, input.date);
    to = { accountId: sourcePosting.accountId, invoiceId: inv.id };
  }
  const draft = L.refund({ original: basePostings, sourceAccountId: sourcePosting.accountId, amountCents: input.amountCents, alreadyRefundedCents: alreadyRefunded, to });
  return insertEntry(
    tx,
    ownerId,
    { date: input.date, cycleId: c.id, description: input.description, notes: input.notes ?? null, source, refundOfEntryId: planId ? null : original.id, installmentPlanId: planId },
    draft,
  );
}

export const editInput = z.object({
  entryId: id,
  description: text.optional(),
  notes,
  /** Nova subcategoria (troca a conta de despesa/receita sem mudar valores; permitido em ciclo fechado). */
  categoryId: id.optional(),
  /** Só em ciclo aberto (RN-15). */
  date: date.optional(),
  amountCents: amount.optional(),
});

/** Edita uma movimentação (RN-15). Valor e data exigem ciclo aberto; tudo vai para a auditoria. */
export async function editEntry(ctx: Ctx, raw: z.input<typeof editInput>) {
  const input = editInput.parse(raw);
  return ctx.db.transaction(async (tx) => {
    const e = await ownEntry(tx, ctx.ownerId, input.entryId);
    const before = { entry: e, postings: await postingsOf(tx, e.id) };
    if (input.description !== undefined || input.notes !== undefined) {
      await tx
        .update(entry)
        .set({ description: input.description ?? e.description, notes: input.notes === undefined ? e.notes : input.notes, updatedAt: new Date() })
        .where(eq(entry.id, e.id));
    }
    if (input.categoryId) {
      const accounts = await tx.select().from(ledgerAccount).where(eq(ledgerAccount.ownerId, ctx.ownerId));
      const kindOf = new Map(accounts.map((a) => [a.id, a]));
      const target = kindOf.get(input.categoryId);
      if (!target || target.subtype !== "category" || !target.parentId) throw new UseCaseError("Escolha uma subcategoria");
      const catPostings = before.postings.filter((p) => kindOf.get(p.ledgerAccountId)?.subtype === "category" && kindOf.get(p.ledgerAccountId)?.kind === target.kind);
      if (catPostings.length !== 1) throw new UseCaseError("Esta movimentação não tem uma categoria única para trocar");
      await tx.update(posting).set({ ledgerAccountId: target.id }).where(eq(posting.id, catPostings[0]!.id));
    }
    if (input.date !== undefined || input.amountCents !== undefined) {
      const c = await ensureCycleRow(tx, e.cycleId);
      if (c.status === "closed") throw new UseCaseError("Ciclo fechado: reabra para mudar valor ou data", "CLOSED");
      if (input.date && input.date !== e.date) {
        const nc = await openCycle(tx, ctx.ownerId, input.date, e.isSalary);
        await tx.update(entry).set({ date: input.date, cycleId: nc.id, updatedAt: new Date() }).where(eq(entry.id, e.id));
        // compras no cartão mudam de fatura conforme a nova data
        for (const p of before.postings.filter((x) => x.invoiceId)) {
          const inv = await invoiceForDate(tx, ctx.ownerId, p.ledgerAccountId, input.date);
          await tx.update(posting).set({ invoiceId: inv.id }).where(eq(posting.id, p.id));
        }
      }
      if (input.amountCents !== undefined) await rescale(tx, e.id, input.amountCents);
    }
    const after = { entry: await ownEntry(tx, ctx.ownerId, e.id), postings: await postingsOf(tx, e.id) };
    await audit(tx, ctx.ownerId, "entry", e.id, "update", before, after);
  });
}

async function ensureCycleRow(q: Q, cycleId: string) {
  const [c] = await q.select().from(cycle).where(eq(cycle.id, cycleId));
  return c!;
}

/** Muda o valor de face proporcionalmente, mantendo Σ = 0 (o resto fica no maior lançamento negativo). */
export async function rescale(q: Q, entryId: string, newAmountCents: number) {
  const ps = await postingsOf(q, entryId);
  const face = L.entryAmount(ps.map((p) => ({ accountId: p.ledgerAccountId, amountCents: p.amountCents })));
  if (face === newAmountCents) return;
  const scaled = ps.map((p) => ({ id: p.id, amount: Math.round((p.amountCents * newAmountCents) / face) }));
  const drift = scaled.reduce((a, p) => a + p.amount, 0);
  if (drift !== 0) {
    const anchor = [...scaled].sort((a, b) => a.amount - b.amount)[0]!;
    anchor.amount -= drift;
  }
  if (scaled.some((p) => p.amount === 0)) throw new UseCaseError("Valor pequeno demais para o rateio");
  for (const p of scaled) await q.update(posting).set({ amountCents: p.amount }).where(eq(posting.id, p.id));
}

/** Exclusão lógica (RN-15): conciliada → a linha importada volta para a revisão. */
export async function deleteEntry(ctx: Ctx, raw: { entryId: string; reason?: string }) {
  const input = z.object({ entryId: id, reason: z.string().trim().max(200).optional() }).parse(raw);
  return ctx.db.transaction(async (tx) => {
    const e = await ownEntry(tx, ctx.ownerId, input.entryId);
    const c = await ensureCycleRow(tx, e.cycleId);
    if (c.status === "closed") throw new UseCaseError("Ciclo fechado: reabra para excluir", "CLOSED");
    await tx.update(entry).set({ deletedAt: new Date(), deletedReason: input.reason ?? null, updatedAt: new Date() }).where(eq(entry.id, e.id));
    await tx
      .update(importLine)
      .set({ status: "review", entryId: null, matchReason: "Movimentação excluída: revisar a linha" })
      .where(and(eq(importLine.entryId, e.id), eq(importLine.ownerId, ctx.ownerId)));
    await audit(tx, ctx.ownerId, "entry", e.id, "delete", e, null, input.reason);
  });
}

/** Confirma um previsto (RN-07.3): o valor real substitui o previsto. */
export async function confirmPlanned(ctx: Ctx, raw: { entryId: string; amountCents?: number; date?: string }) {
  const input = z.object({ entryId: id, amountCents: amount.optional(), date: date.optional() }).parse(raw);
  return ctx.db.transaction((tx) => confirmPlannedTx(tx, ctx.ownerId, input));
}

export async function confirmPlannedTx(tx: Q, ownerId: string, input: { entryId: string; amountCents?: number; date?: string }) {
  const e = await ownEntry(tx, ownerId, input.entryId);
  if (e.status !== "planned") throw new UseCaseError("Esta movimentação não está prevista");
  const patch: Partial<typeof e> = { status: "confirmed", updatedAt: new Date() };
  if (input.date && input.date !== e.date) {
    const c = await openCycle(tx, ownerId, input.date, e.isSalary);
    patch.date = input.date;
    patch.cycleId = c.id;
  }
  await tx.update(entry).set(patch).where(eq(entry.id, e.id));
  if (input.amountCents) await rescale(tx, e.id, input.amountCents);
  await audit(tx, ownerId, "entry", e.id, "confirm", e, input);
}

export async function discardPlanned(ctx: Ctx, raw: { entryId: string }) {
  const input = z.object({ entryId: id }).parse(raw);
  return ctx.db.transaction(async (tx) => {
    const e = await ownEntry(tx, ctx.ownerId, input.entryId);
    if (e.status !== "planned") throw new UseCaseError("Só previstos podem ser descartados");
    await tx.update(entry).set({ status: "discarded", updatedAt: new Date() }).where(eq(entry.id, e.id));
    await audit(tx, ctx.ownerId, "entry", e.id, "discard", e, null);
  });
}

/** Garante que exista o ciclo atual (para telas). */
export async function ensureCurrentCycle(ctx: Ctx, today: LocalDate) {
  return ensureCycle(ctx.db, ctx.ownerId, cycleOf(today));
}
