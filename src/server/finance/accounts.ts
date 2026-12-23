import { and, asc, eq, isNull, lte, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { balanceSnapshot, bankAccountDetail, cardDetail, entry, ledgerAccount, posting } from "@/infra/db/schema";
import { investmentYield, openingBalance } from "@/domain/ledger/entries";
import { isLocalDate, type LocalDate } from "@/domain/dates/dates";
import { audit, calendarFor, cycleForEntry, ownAccount, systemAccount, todayOf, UseCaseError, type Ctx, type Q } from "./ctx";
import { insertEntry } from "./persist";
import { invoiceForDate } from "./invoices";
import { categoryByName, INCOME_YIELD } from "./setup";

const date = z.string().refine(isLocalDate, "Data inválida");
const cents = z.number().int().min(-1_000_000_000_00).max(1_000_000_000_00);

export const bankAccountInput = z.object({
  name: z.string().trim().min(1).max(60),
  institution: z.string().trim().min(1).max(60),
  subtype: z.enum(["bank", "investment", "cash"]),
  openingCents: cents.default(0),
  openingDate: date,
  holdsThirdParty: z.boolean().default(false),
});

export async function createBankAccount(ctx: Ctx, raw: z.input<typeof bankAccountInput>) {
  const input = bankAccountInput.parse(raw);
  return ctx.db.transaction(async (tx) => {
    const [acc] = await tx
      .insert(ledgerAccount)
      .values({ ownerId: ctx.ownerId, kind: "asset", subtype: input.subtype, name: input.name })
      .returning();
    await tx.insert(bankAccountDetail).values({ ledgerAccountId: acc!.id, institution: input.institution, holdsThirdParty: input.holdsThirdParty });
    if (input.openingCents !== 0) {
      const equity = await systemAccount(tx, ctx.ownerId, "opening");
      const c = await cycleForEntry(tx, ctx.ownerId, input.openingDate, false);
      await insertEntry(tx, ctx.ownerId, { date: input.openingDate, cycleId: c.id, description: `Saldo inicial · ${input.name}` }, openingBalance({ accountId: acc!.id, equityAccountId: equity.id, amountCents: input.openingCents }));
    }
    await audit(tx, ctx.ownerId, "ledger_account", acc!.id, "create", null, input);
    return acc!;
  });
}

export const cardInput = z.object({
  name: z.string().trim().min(1).max(60),
  paymentAccountId: z.string().uuid(),
  dueDay: z.number().int().min(1).max(31),
  closingOffset: z.number().int().min(0).max(31),
  closingOffsetUnit: z.enum(["business_days", "calendar_days"]),
  dueAdjustment: z.enum(["next", "previous", "none"]).default("next"),
  plannedPaymentRule: z.enum(["on_due", "on_payday", "fixed_day"]).default("on_due"),
  plannedPaymentDay: z.number().int().min(1).max(31).nullable().default(null),
  closingDayGoesToNext: z.boolean().default(true),
  creditLimitCents: z.number().int().min(0).nullable().default(null),
  /** Dívida atual em aberto no cartão (positiva), na data informada. */
  openingDebtCents: z.number().int().min(0).default(0),
  openingDate: date,
});

export async function createCard(ctx: Ctx, raw: z.input<typeof cardInput>) {
  const input = cardInput.parse(raw);
  return ctx.db.transaction(async (tx) => {
    await ownAccount(tx, ctx.ownerId, input.paymentAccountId, ["bank"]);
    const [acc] = await tx.insert(ledgerAccount).values({ ownerId: ctx.ownerId, kind: "liability", subtype: "credit_card", name: input.name }).returning();
    await tx.insert(cardDetail).values({
      ledgerAccountId: acc!.id,
      paymentAccountId: input.paymentAccountId,
      dueDay: input.dueDay,
      closingOffset: input.closingOffset,
      closingOffsetUnit: input.closingOffsetUnit,
      dueAdjustment: input.dueAdjustment,
      plannedPaymentRule: input.plannedPaymentRule,
      plannedPaymentDay: input.plannedPaymentDay,
      closingDayGoesToNext: input.closingDayGoesToNext,
      creditLimitCents: input.creditLimitCents,
    });
    if (input.openingDebtCents > 0) {
      const equity = await systemAccount(tx, ctx.ownerId, "opening");
      const inv = await invoiceForDate(tx, ctx.ownerId, acc!.id, input.openingDate, await calendarFor(tx, ctx.ownerId));
      const c = await cycleForEntry(tx, ctx.ownerId, input.openingDate, false);
      await insertEntry(tx, ctx.ownerId, { date: input.openingDate, cycleId: c.id, description: `Saldo inicial · ${input.name}` }, openingBalance({ accountId: acc!.id, equityAccountId: equity.id, amountCents: -input.openingDebtCents, invoiceId: inv.id }));
    }
    await audit(tx, ctx.ownerId, "ledger_account", acc!.id, "create", null, input);
    return acc!;
  });
}

export const cardRulesUpdate = cardInput.pick({ dueDay: true, closingOffset: true, closingOffsetUnit: true, dueAdjustment: true, plannedPaymentRule: true, plannedPaymentDay: true, closingDayGoesToNext: true, creditLimitCents: true, paymentAccountId: true }).extend({ cardId: z.string().uuid() });

export async function updateCardRules(ctx: Ctx, raw: z.input<typeof cardRulesUpdate>) {
  const { cardId, ...rules } = cardRulesUpdate.parse(raw);
  return ctx.db.transaction(async (tx) => {
    await ownAccount(tx, ctx.ownerId, cardId, ["credit_card"]);
    await ownAccount(tx, ctx.ownerId, rules.paymentAccountId, ["bank"]);
    const [before] = await tx.select().from(cardDetail).where(eq(cardDetail.ledgerAccountId, cardId));
    await tx.update(cardDetail).set(rules).where(eq(cardDetail.ledgerAccountId, cardId));
    await audit(tx, ctx.ownerId, "card_detail", cardId, "update", before, rules);
  });
}

export async function renameOrArchiveAccount(ctx: Ctx, raw: { accountId: string; name?: string; archived?: boolean }) {
  const input = z.object({ accountId: z.string().uuid(), name: z.string().trim().min(1).max(60).optional(), archived: z.boolean().optional() }).parse(raw);
  return ctx.db.transaction(async (tx) => {
    const [acc] = await tx.select().from(ledgerAccount).where(and(eq(ledgerAccount.id, input.accountId), eq(ledgerAccount.ownerId, ctx.ownerId)));
    if (!acc) throw new UseCaseError("Conta não encontrada", "NOT_FOUND");
    if (acc.subtype === "opening") throw new UseCaseError("Conta do sistema");
    const patch: Partial<typeof acc> = {};
    if (input.name) patch.name = input.name;
    if (input.archived !== undefined) patch.archived = input.archived;
    await tx.update(ledgerAccount).set(patch).where(eq(ledgerAccount.id, acc.id));
    await audit(tx, ctx.ownerId, "ledger_account", acc.id, "update", acc, patch);
  });
}

/** Saldo de uma conta: Σ lançamentos confirmados, não excluídos, até a data. */
export async function balanceAt(q: Q, accountId: string, at: LocalDate): Promise<number> {
  const [row] = await q
    .select({ total: sql<string>`coalesce(sum(${posting.amountCents}), 0)` })
    .from(posting)
    .innerJoin(entry, eq(entry.id, posting.entryId))
    .where(and(eq(posting.ledgerAccountId, accountId), eq(entry.status, "confirmed"), isNull(entry.deletedAt), lte(entry.date, at)));
  return Number(row?.total ?? 0);
}

export const snapshotInput = z.object({ accountId: z.string().uuid(), date, balanceCents: cents, source: z.enum(["manual", "import"]).default("manual") });

/**
 * Saldo real de conferência. Na Reserva (investimento), a diferença entre o saldo
 * real e o saldo do livro vira rendimento "Rendimentos" (RN-14).
 */
export async function addSnapshot(ctx: Ctx, raw: z.input<typeof snapshotInput>) {
  const input = snapshotInput.parse(raw);
  return ctx.db.transaction(async (tx) => {
    const acc = await ownAccount(tx, ctx.ownerId, input.accountId, ["bank", "investment", "cash", "credit_card"]);
    await tx.insert(balanceSnapshot).values({ ownerId: ctx.ownerId, accountId: acc.id, date: input.date, balanceCents: input.balanceCents, source: input.source });
    const book = await balanceAt(tx, acc.id, input.date);
    let yieldCents = 0;
    if (acc.subtype === "investment" && input.balanceCents !== book) {
      yieldCents = input.balanceCents - book;
      const income = await categoryByName(tx, ctx.ownerId, "income", INCOME_YIELD);
      const c = await cycleForEntry(tx, ctx.ownerId, input.date, false);
      await insertEntry(tx, ctx.ownerId, { date: input.date, cycleId: c.id, description: `Rendimento · ${acc.name}` }, investmentYield({ investmentAccountId: acc.id, incomeCategoryId: income.id, amountCents: yieldCents }));
    }
    const shown = acc.subtype === "credit_card" ? -book : book;
    return { bookCents: shown, differenceCents: acc.subtype === "investment" ? 0 : input.balanceCents - shown, yieldCents };
  });
}

export type AccountView = {
  id: string;
  name: string;
  subtype: string;
  balanceCents: number;
  lastSnapshot: { date: string; balanceCents: number } | null;
  archived: boolean;
};

/** Contas com saldo atual (cartão: dívida positiva). */
export async function listAccounts(ctx: Ctx): Promise<AccountView[]> {
  const today = todayOf(ctx);
  const accounts = await ctx.db
    .select()
    .from(ledgerAccount)
    .where(and(eq(ledgerAccount.ownerId, ctx.ownerId), ne(ledgerAccount.subtype, "category"), ne(ledgerAccount.subtype, "opening")))
    .orderBy(asc(ledgerAccount.sort), asc(ledgerAccount.name));
  const sums = await ctx.db
    .select({ id: posting.ledgerAccountId, total: sql<string>`coalesce(sum(${posting.amountCents}), 0)` })
    .from(posting)
    .innerJoin(entry, eq(entry.id, posting.entryId))
    .where(and(eq(posting.ownerId, ctx.ownerId), eq(entry.status, "confirmed"), isNull(entry.deletedAt), lte(entry.date, today)))
    .groupBy(posting.ledgerAccountId);
  const snaps = await ctx.db.select().from(balanceSnapshot).where(eq(balanceSnapshot.ownerId, ctx.ownerId)).orderBy(asc(balanceSnapshot.date), asc(balanceSnapshot.createdAt));
  const sumBy = new Map(sums.map((s) => [s.id, Number(s.total)]));
  const snapBy = new Map(snaps.map((s) => [s.accountId, { date: s.date, balanceCents: s.balanceCents }]));
  return accounts.map((a) => {
    const raw = sumBy.get(a.id) ?? 0;
    const balance = a.kind === "liability" ? -raw || 0 : raw;
    return { id: a.id, name: a.name, subtype: a.subtype, balanceCents: balance, lastSnapshot: snapBy.get(a.id) ?? null, archived: a.archived };
  });
}
