import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { auditLog, cycle, entry, importLine, invoice, ledgerAccount, posting, recurrence } from "@/infra/db/schema";
import { committedAhead, freeToSpend, project, type CashMovement } from "@/domain/planning/forecast";
import { reservaYield, essentialMonthlyCost, reserveStatus } from "@/domain/planning/reserve";
import { cycleOf, cyclesBetween, nextCycle, previousCycle, paydayInMonth, type Cycle } from "@/domain/dates/cycles";
import { addDays, compare, parts, type LocalDate } from "@/domain/dates/dates";
import { calendarFor, settingsOf, todayOf, type Ctx } from "./ctx";
import { listAccounts } from "./accounts";
import { envelopeStatus } from "./envelopes";
import { openInvoices } from "./invoices";
import { partnerView } from "./people";
import { currentHorizon } from "./recurrences";
import { closeReminder } from "./cycles";

/** Movimentos de caixa previstos nas contas correntes (para Livre para gastar e projeção). */
export async function plannedCashMovements(ctx: Ctx): Promise<CashMovement[]> {
  const banks = await ctx.db
    .select({ id: ledgerAccount.id })
    .from(ledgerAccount)
    .where(and(eq(ledgerAccount.ownerId, ctx.ownerId), eq(ledgerAccount.subtype, "bank"), eq(ledgerAccount.archived, false)));
  const bankIds = banks.map((b) => b.id);
  const out: CashMovement[] = [];
  if (bankIds.length) {
    const rows = await ctx.db
      .select({ date: entry.date, amount: posting.amountCents, description: entry.description })
      .from(posting)
      .innerJoin(entry, eq(entry.id, posting.entryId))
      .where(and(inArray(posting.ledgerAccountId, bankIds), eq(entry.status, "planned"), isNull(entry.deletedAt)));
    for (const r of rows) out.push({ date: r.date, amountCents: r.amount, label: r.description, status: "planned" });
  }
  // faturas: o valor em aberto sai na data planejada de pagamento (RN-02, RN-05)
  const names = new Map(
    (await ctx.db.select({ id: ledgerAccount.id, name: ledgerAccount.name }).from(ledgerAccount).where(eq(ledgerAccount.ownerId, ctx.ownerId))).map((a) => [a.id, a.name]),
  );
  for (const inv of await openInvoices(ctx.db, ctx.ownerId)) {
    out.push({ date: inv.plannedPaymentDate, amountCents: -inv.outstandingCents, label: `Fatura ${names.get(inv.cardAccountId) ?? ""}`.trim(), status: "planned" });
  }
  return out.sort((a, b) => compare(a.date, b.date));
}

async function sumConfirmed(ctx: Ctx, accountIds: string[], until: LocalDate) {
  if (!accountIds.length) return 0;
  const [row] = await ctx.db
    .select({ total: sql<string>`coalesce(sum(${posting.amountCents}), 0)` })
    .from(posting)
    .innerJoin(entry, eq(entry.id, posting.entryId))
    .where(and(inArray(posting.ledgerAccountId, accountIds), eq(entry.status, "confirmed"), isNull(entry.deletedAt), lte(entry.date, until)));
  return Number(row?.total ?? 0);
}

/** Tudo que a tela Início mostra. */
export async function homeData(ctx: Ctx) {
  const today = todayOf(ctx);
  const current = cycleOf(today);
  const accounts = await listAccounts(ctx);
  const active = accounts.filter((a) => !a.archived);
  const bank = active.filter((a) => a.subtype === "bank").reduce((a, b) => a + b.balanceCents, 0);
  const relativeCash = active.find((a) => a.subtype === "third_party_cash")?.balanceCents ?? 0;
  const partnerBalance = active.find((a) => a.subtype === "person_balance")?.balanceCents ?? 0;
  const reserva = active.filter((a) => a.subtype === "investment").reduce((a, b) => a + b.balanceCents, 0);
  const envelopes = await envelopeStatus(ctx);
  const planned = await plannedCashMovements(ctx);

  // Salário antecipado (já recebido, competência no ciclo seguinte) fica fora
  const [early] = await ctx.db
    .select({ total: sql<string>`coalesce(sum(case when ${posting.amountCents} > 0 then ${posting.amountCents} else 0 end), 0)` })
    .from(posting)
    .innerJoin(entry, eq(entry.id, posting.entryId))
    .innerJoin(cycle, eq(cycle.id, entry.cycleId))
    .innerJoin(ledgerAccount, eq(ledgerAccount.id, posting.ledgerAccountId))
    .where(and(eq(entry.ownerId, ctx.ownerId), eq(entry.isSalary, true), eq(entry.status, "confirmed"), isNull(entry.deletedAt), lte(entry.date, today), sql`${cycle.startDate} > ${current.start}`, eq(ledgerAccount.subtype, "bank")));

  const free = freeToSpend({
    today,
    bankBalancesCents: bank,
    envelopeRemainingCents: envelopes.map((e) => e.remainingCents),
    thirdPartyCashCents: relativeCash,
    plannedOutflows: planned,
    earlySalaryCents: Number(early?.total ?? 0),
    owedToOthersCents: partnerBalance < 0 ? -partnerBalance : 0,
  });
  const endOfCycle = project(today, bank, planned, current.end)[0]?.endBalanceCents ?? bank;
  const ahead = committedAhead(today, planned);
  const upcoming = planned.filter((m) => m.amountCents < 0 && compare(m.date, addDays(today, 21)) <= 0).slice(0, 8);

  // reserva (RN-14): custo essencial dos ciclos fechados
  const settings = await settingsOf(ctx.db, ctx.ownerId);
  const essential = await essentialByClosedCycle(ctx);
  const cost = essentialMonthlyCost(essential.map((e) => e.cents));
  const reserve = reserveStatus({ reservaCents: reserva, essentialCostCents: cost.costCents, months: settings?.reserveMonths ?? 6 });

  return {
    today,
    cycle: current,
    free,
    endOfCycleCents: endOfCycle,
    ahead,
    envelopes,
    upcoming,
    partner: { balanceCents: partnerBalance },
    relativeCashCents: relativeCash,
    reserve: { ...reserve, reservaCents: reserva, costCents: cost.costCents, estimate: cost.estimate, months: settings?.reserveMonths ?? 6 },
    startCycle: await startCycleItems(ctx, today, current),
    closeReminder: await closeReminder(ctx),
  };
}

/** F2a "Começar o ciclo": previstos do dia do salário até hoje, ainda pendentes. */
async function startCycleItems(ctx: Ctx, today: LocalDate, current: Cycle) {
  const cal = await calendarFor(ctx.db, ctx.ownerId);
  const { year, month } = parts(current.start);
  const payday = paydayInMonth(year, month, cal);
  const firstDay = compare(payday, current.start) < 0 ? payday : current.start;
  if (compare(today, firstDay) < 0) return [];
  const rows = await ctx.db
    .select({ id: entry.id, date: entry.date, description: entry.description, kind: entry.kind, amount: sql<string>`sum(case when ${posting.amountCents} > 0 then ${posting.amountCents} else 0 end)` })
    .from(entry)
    .innerJoin(posting, eq(posting.entryId, entry.id))
    .where(and(eq(entry.ownerId, ctx.ownerId), eq(entry.status, "planned"), isNull(entry.deletedAt), gte(entry.date, firstDay), lte(entry.date, addDays(current.start, 1)), lte(entry.date, today)))
    .groupBy(entry.id)
    .orderBy(asc(entry.date));
  const invoices = (await openInvoices(ctx.db, ctx.ownerId)).filter((i) => compare(i.plannedPaymentDate, today) <= 0 && compare(i.plannedPaymentDate, firstDay) >= 0);
  return [
    ...rows.map((r) => ({ type: "entry" as const, id: r.id, date: r.date, description: r.description, amountCents: Number(r.amount) })),
    ...invoices.map((i) => ({ type: "invoice" as const, id: i.id, date: i.plannedPaymentDate, description: "Pagamento de fatura", amountCents: i.outstandingCents })),
  ];
}

/** Despesas essenciais (sua parte) por ciclo fechado. */
export async function essentialByClosedCycle(ctx: Ctx) {
  const rows = await ctx.db
    .select({ start: cycle.startDate, cents: sql<string>`coalesce(sum(${posting.amountCents}), 0)` })
    .from(posting)
    .innerJoin(entry, eq(entry.id, posting.entryId))
    .innerJoin(cycle, eq(cycle.id, entry.cycleId))
    .innerJoin(ledgerAccount, eq(ledgerAccount.id, posting.ledgerAccountId))
    .where(and(eq(entry.ownerId, ctx.ownerId), eq(cycle.status, "closed"), eq(ledgerAccount.isEssential, true), eq(ledgerAccount.kind, "expense"), eq(entry.status, "confirmed"), isNull(entry.deletedAt)))
    .groupBy(cycle.startDate)
    .orderBy(asc(cycle.startDate));
  return rows.map((r) => ({ start: r.start, cents: Number(r.cents) }));
}

/** Projeção por ciclo até o horizonte. */
export async function projectionData(ctx: Ctx) {
  const today = todayOf(ctx);
  const accounts = await listAccounts(ctx);
  const bank = accounts.filter((a) => a.subtype === "bank" && !a.archived).reduce((a, b) => a + b.balanceCents, 0);
  const planned = await plannedCashMovements(ctx);
  const horizon = await currentHorizon(ctx.db, ctx.ownerId, today);
  return { horizon, startBalanceCents: bank, cycles: project(today, bank, planned, horizon) };
}

export type EntryFilter = {
  cycleStart?: string;
  q?: string;
  accountId?: string;
  categoryId?: string;
  kind?: string;
  status?: "planned" | "confirmed" | "discarded" | "overdue";
  tab?: "all" | "planned";
};

export type EntryRow = {
  id: string;
  date: string;
  description: string;
  kind: string;
  status: string;
  source: string;
  amountCents: number;
  overdue: boolean;
  accounts: Array<{ id: string; name: string; subtype: string; kind: string; amountCents: number }>;
  installment: string | null;
};

/** Lista de movimentações com busca e filtros. */
export async function listEntries(ctx: Ctx, f: EntryFilter = {}): Promise<EntryRow[]> {
  const today = todayOf(ctx);
  const conds = [eq(entry.ownerId, ctx.ownerId), isNull(entry.deletedAt)];
  if (f.cycleStart && !f.q) {
    const c = cycleOf(f.cycleStart);
    if (f.tab === "planned") conds.push(lte(entry.date, nextCycle(c).end));
    else conds.push(and(gte(entry.date, c.start), lte(entry.date, c.end))!);
  }
  if (f.tab === "planned") conds.push(eq(entry.status, "planned"));
  else if (f.status === "overdue") conds.push(eq(entry.status, "planned"), sql`${entry.date} < ${today}`);
  else if (f.status) conds.push(eq(entry.status, f.status));
  else conds.push(ne(entry.status, "discarded"));
  if (f.kind) conds.push(sql`${entry.kind} = ${f.kind}`);
  if (f.q) {
    const like = `%${f.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    conds.push(or(ilike(entry.description, like), ilike(entry.notes, like))!);
  }
  if (f.accountId || f.categoryId) {
    const accId = f.accountId ?? f.categoryId!;
    const ids = ctx.db.select({ id: posting.entryId }).from(posting).where(and(eq(posting.ledgerAccountId, accId), eq(posting.ownerId, ctx.ownerId)));
    conds.push(inArray(entry.id, ids));
  }
  const rows = await ctx.db.select().from(entry).where(and(...conds)).orderBy(desc(entry.date), desc(entry.createdAt)).limit(500);
  if (!rows.length) return [];
  const ps = await ctx.db
    .select({ entryId: posting.entryId, amount: posting.amountCents, id: ledgerAccount.id, name: ledgerAccount.name, subtype: ledgerAccount.subtype, kind: ledgerAccount.kind })
    .from(posting)
    .innerJoin(ledgerAccount, eq(ledgerAccount.id, posting.ledgerAccountId))
    .where(inArray(posting.entryId, rows.map((r) => r.id)));
  const plans = new Map<string, number>();
  for (const r of rows) if (r.installmentPlanId) plans.set(r.installmentPlanId, 0);
  return rows.map((r) => {
    const mine = ps.filter((p) => p.entryId === r.id);
    return {
      id: r.id,
      date: r.date,
      description: r.description,
      kind: r.kind,
      status: r.status,
      source: r.source,
      amountCents: mine.reduce((a, p) => a + (p.amount > 0 ? p.amount : 0), 0),
      overdue: r.status === "planned" && compare(r.date, today) < 0,
      accounts: mine.map((p) => ({ id: p.id, name: p.name, subtype: p.subtype, kind: p.kind, amountCents: p.amount })),
      installment: r.installmentNumber ? `${r.installmentNumber}` : null,
    };
  });
}

/** Detalhe (duas datas, rateio, vínculos e histórico). */
export async function entryDetail(ctx: Ctx, entryId: string) {
  const [e] = await ctx.db.select().from(entry).where(and(eq(entry.id, entryId), eq(entry.ownerId, ctx.ownerId)));
  if (!e) return null;
  const ps = await ctx.db
    .select({ id: posting.id, amountCents: posting.amountCents, invoiceId: posting.invoiceId, settleMode: posting.settleMode, settledBy: posting.settledByEntryId, account: ledgerAccount })
    .from(posting)
    .innerJoin(ledgerAccount, eq(ledgerAccount.id, posting.ledgerAccountId))
    .where(eq(posting.entryId, e.id));
  const invIds = ps.map((p) => p.invoiceId).filter((x): x is string => !!x);
  const invs = invIds.length ? await ctx.db.select().from(invoice).where(inArray(invoice.id, invIds)) : [];
  const history = await ctx.db.select().from(auditLog).where(and(eq(auditLog.ownerId, ctx.ownerId), eq(auditLog.entityId, e.id))).orderBy(desc(auditLog.at));
  const lines = await ctx.db.select().from(importLine).where(and(eq(importLine.entryId, e.id), eq(importLine.ownerId, ctx.ownerId)));
  const [c] = await ctx.db.select().from(cycle).where(eq(cycle.id, e.cycleId));
  const [rec] = e.recurrenceId ? await ctx.db.select().from(recurrence).where(eq(recurrence.id, e.recurrenceId)) : [];
  // data de caixa (RN-02): pagamento planejado da fatura, no cartão; a própria data nas contas
  const cashDate = invs[0]?.plannedPaymentDate ?? e.date;
  return { entry: e, cycle: c!, cashDate, postings: ps, invoices: invs, history, importLines: lines, recurrence: rec ?? null };
}

/** Relatórios: gasto por categoria (sua parte, por competência), comparação, fluxo e patrimônio. */
export async function spendingByCategory(ctx: Ctx, range: { from: LocalDate; to: LocalDate; by: "cycle" | "month" }) {
  const dateCond = range.by === "cycle" ? and(gte(cycle.startDate, range.from), lte(cycle.startDate, range.to)) : and(gte(entry.date, range.from), lte(entry.date, range.to));
  const rows = await ctx.db
    .select({
      categoryId: ledgerAccount.id,
      name: ledgerAccount.name,
      parentId: ledgerAccount.parentId,
      essential: ledgerAccount.isEssential,
      cents: sql<string>`coalesce(sum(${posting.amountCents}), 0)`,
      refunds: sql<string>`coalesce(sum(case when ${entry.kind} = 'refund' then ${posting.amountCents} else 0 end), 0)`,
    })
    .from(posting)
    .innerJoin(entry, eq(entry.id, posting.entryId))
    .innerJoin(cycle, eq(cycle.id, entry.cycleId))
    .innerJoin(ledgerAccount, eq(ledgerAccount.id, posting.ledgerAccountId))
    .where(and(eq(entry.ownerId, ctx.ownerId), eq(ledgerAccount.kind, "expense"), eq(entry.status, "confirmed"), isNull(entry.deletedAt), dateCond))
    .groupBy(ledgerAccount.id);
  const parents = await ctx.db.select({ id: ledgerAccount.id, name: ledgerAccount.name }).from(ledgerAccount).where(and(eq(ledgerAccount.ownerId, ctx.ownerId), eq(ledgerAccount.kind, "expense"), isNull(ledgerAccount.parentId)));
  const groups = parents
    .map((p) => {
      const subs = rows.filter((r) => r.parentId === p.id).map((r) => ({ id: r.categoryId, name: r.name, essential: r.essential, cents: Number(r.cents), refundsCents: -Number(r.refunds) }));
      return { id: p.id, name: p.name, cents: subs.reduce((a, s) => a + s.cents, 0), subs: subs.filter((s) => s.cents !== 0 || s.refundsCents !== 0).sort((a, b) => b.cents - a.cents) };
    })
    .filter((g) => g.subs.length)
    .sort((a, b) => b.cents - a.cents);
  return { total: groups.reduce((a, g) => a + g.cents, 0), groups };
}

/** Gasto total por ciclo (comparação entre ciclos), receitas e fluxo de caixa. */
export async function cycleSeries(ctx: Ctx, count = 6) {
  const today = todayOf(ctx);
  const last = cycleOf(today);
  let first = last;
  for (let i = 1; i < count; i++) first = previousCycle(first);
  const cycles = cyclesBetween(first, last);
  const rows = await ctx.db
    .select({ start: cycle.startDate, kind: ledgerAccount.kind, cents: sql<string>`coalesce(sum(${posting.amountCents}), 0)` })
    .from(posting)
    .innerJoin(entry, eq(entry.id, posting.entryId))
    .innerJoin(cycle, eq(cycle.id, entry.cycleId))
    .innerJoin(ledgerAccount, eq(ledgerAccount.id, posting.ledgerAccountId))
    .where(and(eq(entry.ownerId, ctx.ownerId), inArray(ledgerAccount.kind, ["expense", "income"]), eq(entry.status, "confirmed"), isNull(entry.deletedAt), gte(cycle.startDate, first.start), lte(cycle.startDate, last.start)))
    .groupBy(cycle.startDate, ledgerAccount.kind);
  return cycles.map((c) => ({
    cycle: c,
    expenseCents: Number(rows.find((r) => r.start === c.start && r.kind === "expense")?.cents ?? 0),
    incomeCents: -Number(rows.find((r) => r.start === c.start && r.kind === "income")?.cents ?? 0),
  }));
}

/** Evolução do patrimônio (contas + Reserva − cartões) no fim de cada ciclo. */
export async function netWorthSeries(ctx: Ctx, count = 6) {
  const today = todayOf(ctx);
  let c = cycleOf(today);
  const points: Array<{ date: LocalDate; cents: number; label: string }> = [];
  const accounts = await ctx.db
    .select({ id: ledgerAccount.id })
    .from(ledgerAccount)
    .where(and(eq(ledgerAccount.ownerId, ctx.ownerId), inArray(ledgerAccount.subtype, ["bank", "investment", "cash", "credit_card"])));
  const ids = accounts.map((a) => a.id);
  for (let i = 0; i < count; i++) {
    const at = compare(c.end, today) > 0 ? today : c.end;
    points.unshift({ date: at, cents: await sumConfirmed(ctx, ids, at), label: c.start });
    c = previousCycle(c);
  }
  return points;
}

/** Reserva (RN-14): aportes líquidos e rentabilidade acumulada. */
export async function reservaData(ctx: Ctx) {
  const inv = await ctx.db.select().from(ledgerAccount).where(and(eq(ledgerAccount.ownerId, ctx.ownerId), eq(ledgerAccount.subtype, "investment")));
  const out = [];
  for (const acc of inv) {
    const rows = await ctx.db
      .select({ kind: entry.kind, cents: sql<string>`coalesce(sum(${posting.amountCents}), 0)` })
      .from(posting)
      .innerJoin(entry, eq(entry.id, posting.entryId))
      .where(and(eq(posting.ledgerAccountId, acc.id), eq(entry.status, "confirmed"), isNull(entry.deletedAt)))
      .groupBy(entry.kind);
    const balance = rows.reduce((a, r) => a + Number(r.cents), 0);
    const yields = Number(rows.find((r) => r.kind === "investment_yield")?.cents ?? 0);
    out.push({ id: acc.id, name: acc.name, balanceCents: balance, netContributionsCents: balance - yields, yieldCents: reservaYield(balance, balance - yields) });
  }
  return out;
}

export async function categoriesTree(ctx: Ctx) {
  const rows = await ctx.db
    .select()
    .from(ledgerAccount)
    .where(and(eq(ledgerAccount.ownerId, ctx.ownerId), eq(ledgerAccount.subtype, "category")))
    .orderBy(asc(ledgerAccount.sort), asc(ledgerAccount.name));
  const parents = rows.filter((r) => !r.parentId);
  return parents.map((p) => ({ ...p, subs: rows.filter((r) => r.parentId === p.id) }));
}

