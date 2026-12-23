import { and, asc, desc, eq, gte, inArray, isNull, max } from "drizzle-orm";
import { z } from "zod";
import { entry, installmentPlan, ledgerAccount, posting, recurrence } from "@/infra/db/schema";
import { expectedAmount, horizonEnd, occurrences } from "@/domain/planning/recurrence";
import { splitShares, type EntryDraft, type EntryKind, type PostingDraft } from "@/domain/ledger/entries";
import { compare, isLocalDate, type LocalDate } from "@/domain/dates/dates";
import { cycleOf } from "@/domain/dates/cycles";
import { audit, calendarFor, cycleForEntry, ownAccount, systemAccount, todayOf, UseCaseError, lockOwner, type Ctx, type Q } from "./ctx";
import { insertEntry } from "./persist";
import { rescale } from "./entries";
import { invoiceForDate } from "./invoices";

/**
 * Recorrências (RN-07). O modelo de lançamento guarda contas e proporções;
 * o valor de cada previsto é aplicado sobre ele, mantendo Σ = 0.
 */
type TemplateLine = { accountId: string; role: "category" | "person" | "source" | "target"; settleMode?: "item" | "cycle" | null };
type Template = { kind: EntryKind; lines: TemplateLine[]; myPercent?: number };

const date = z.string().refine(isLocalDate, "Data inválida");
const id = z.string().uuid();

export const recurrenceInput = z
  .object({
    description: z.string().trim().min(1).max(140),
    type: z.enum(["expense", "income", "transfer", "pay_partner", "receive_partner"]),
    amountMode: z.enum(["fixed", "variable"]),
    amountCents: z.number().int().positive().max(100_000_000_00),
    frequency: z.enum(["monthly", "weekly"]),
    day: z.number().int().min(1).max(31).nullable().optional(),
    weekday: z.number().int().min(0).max(6).nullable().optional(),
    businessDayRule: z.enum(["previous", "next", "none"]).default("none"),
    isSalary: z.boolean().default(false),
    startsOn: date,
    endsOn: date.nullable().optional(),
    maxOccurrences: z.number().int().min(1).max(600).nullable().optional(),
    categoryId: id.nullable().optional(),
    sourceAccountId: id,
    targetAccountId: id.nullable().optional(),
    split: z.object({ myPercent: z.number().min(0).max(100).default(50), settleMode: z.enum(["item", "cycle"]) }).nullable().optional(),
  })
  .refine((v) => (v.frequency === "monthly" ? !!v.day : v.weekday != null), "Informe o dia");

async function buildTemplate(q: Q, ownerId: string, v: z.infer<typeof recurrenceInput>): Promise<Template> {
  const src = await ownAccount(q, ownerId, v.sourceAccountId, ["bank", "cash", "credit_card", "investment"]);
  switch (v.type) {
    case "expense": {
      if (!v.categoryId) throw new UseCaseError("Escolha a categoria");
      const cat = await ownAccount(q, ownerId, v.categoryId, ["category"]);
      if (cat.kind !== "expense" || !cat.parentId) throw new UseCaseError("Escolha uma subcategoria de despesa");
      const lines: TemplateLine[] = [{ accountId: cat.id, role: "category" }];
      if (v.split) lines.push({ accountId: (await systemAccount(q, ownerId, "person_balance")).id, role: "person", settleMode: v.split.settleMode });
      lines.push({ accountId: src.id, role: "source" });
      return { kind: "purchase", lines, myPercent: v.split?.myPercent };
    }
    case "income": {
      if (!v.categoryId) throw new UseCaseError("Escolha a categoria");
      const cat = await ownAccount(q, ownerId, v.categoryId, ["category"]);
      if (cat.kind !== "income" || !cat.parentId) throw new UseCaseError("Escolha uma subcategoria de receita");
      if (src.subtype === "credit_card") throw new UseCaseError("Receita entra numa conta");
      return { kind: "income", lines: [{ accountId: src.id, role: "target" }, { accountId: cat.id, role: "category" }] };
    }
    case "transfer": {
      if (!v.targetAccountId) throw new UseCaseError("Escolha o destino");
      const to = await ownAccount(q, ownerId, v.targetAccountId, ["bank", "cash", "investment"]);
      return { kind: "transfer", lines: [{ accountId: to.id, role: "target" }, { accountId: src.id, role: "source" }] };
    }
    case "pay_partner":
    case "receive_partner": {
      const partner = await systemAccount(q, ownerId, "person_balance");
      const pay = v.type === "pay_partner";
      return { kind: "settlement", lines: pay ? [{ accountId: partner.id, role: "target", settleMode: "item" }, { accountId: src.id, role: "source" }] : [{ accountId: src.id, role: "target" }, { accountId: partner.id, role: "source", settleMode: "item" }] };
    }
  }
}

/** Lançamentos de um previsto para um valor. */
export function draftFromTemplate(t: Template, amountCents: number, invoiceFor: (accountId: string) => string | null): EntryDraft {
  const postings: PostingDraft[] = [];
  if (t.kind === "purchase") {
    const cat = t.lines.find((l) => l.role === "category")!;
    const person = t.lines.find((l) => l.role === "person");
    const src = t.lines.find((l) => l.role === "source")!;
    if (person) {
      const { mine, other } = splitShares(amountCents, t.myPercent ?? 50);
      postings.push({ accountId: cat.accountId, amountCents: mine }, { accountId: person.accountId, amountCents: other, settleMode: person.settleMode ?? "item" });
    } else postings.push({ accountId: cat.accountId, amountCents });
    postings.push({ accountId: src.accountId, amountCents: -amountCents, invoiceId: invoiceFor(src.accountId) });
  } else {
    const target = t.lines.find((l) => l.role === "target")!;
    const other = t.lines.find((l) => l !== target)!;
    postings.push({ accountId: target.accountId, amountCents, settleMode: target.settleMode ?? null, invoiceId: invoiceFor(target.accountId) });
    postings.push({ accountId: other.accountId, amountCents: -amountCents, settleMode: other.settleMode ?? null, invoiceId: invoiceFor(other.accountId) });
  }
  return { kind: t.kind, postings: postings.filter((p) => p.amountCents !== 0) };
}

export async function createRecurrence(ctx: Ctx, raw: z.input<typeof recurrenceInput>) {
  const v = recurrenceInput.parse(raw);
  const id = await ctx.db.transaction(async (tx) => {
    const template = await buildTemplate(tx, ctx.ownerId, v);
    const [row] = await tx
      .insert(recurrence)
      .values({
        ownerId: ctx.ownerId,
        description: v.description,
        entryTemplate: template,
        amountMode: v.amountMode,
        amountCents: v.amountCents,
        frequency: v.frequency,
        day: v.frequency === "monthly" ? v.day ?? null : null,
        weekday: v.frequency === "weekly" ? v.weekday ?? null : null,
        businessDayRule: v.businessDayRule,
        isSalary: v.isSalary,
        cashAccountId: v.sourceAccountId,
        startsOn: v.startsOn,
        endsOn: v.endsOn ?? null,
        maxOccurrences: v.maxOccurrences ?? null,
      })
      .returning({ id: recurrence.id });
    await audit(tx, ctx.ownerId, "recurrence", row!.id, "create", null, v);
    return row!.id;
  });
  await generatePlanned(ctx);
  return id;
}

/** Alterar afeta só os previstos futuros (RN-07.6): apaga os futuros e gera de novo. */
export async function updateRecurrence(ctx: Ctx, recurrenceId: string, raw: z.input<typeof recurrenceInput>) {
  const v = recurrenceInput.parse(raw);
  await ctx.db.transaction(async (tx) => {
    const [r] = await tx.select().from(recurrence).where(and(eq(recurrence.id, recurrenceId), eq(recurrence.ownerId, ctx.ownerId)));
    if (!r) throw new UseCaseError("Recorrência não encontrada", "NOT_FOUND");
    const template = await buildTemplate(tx, ctx.ownerId, v);
    await dropFuturePlanned(tx, ctx.ownerId, recurrenceId, todayOf(ctx));
    const patch = {
      description: v.description,
      entryTemplate: template,
      amountMode: v.amountMode,
      amountCents: v.amountCents,
      frequency: v.frequency,
      day: v.frequency === "monthly" ? v.day ?? null : null,
      weekday: v.frequency === "weekly" ? v.weekday ?? null : null,
      businessDayRule: v.businessDayRule,
      isSalary: v.isSalary,
      cashAccountId: v.sourceAccountId,
      startsOn: v.startsOn,
      endsOn: v.endsOn ?? null,
      maxOccurrences: v.maxOccurrences ?? null,
    };
    await tx.update(recurrence).set(patch).where(eq(recurrence.id, r.id));
    await audit(tx, ctx.ownerId, "recurrence", r.id, "update", r, patch);
  });
  await generatePlanned(ctx);
}

/** Encerrar apaga os previstos futuros (RN-07.6). */
export async function endRecurrence(ctx: Ctx, raw: { recurrenceId: string; endsOn?: string }) {
  const input = z.object({ recurrenceId: id, endsOn: date.optional() }).parse(raw);
  const today = todayOf(ctx);
  await ctx.db.transaction(async (tx) => {
    const [r] = await tx.select().from(recurrence).where(and(eq(recurrence.id, input.recurrenceId), eq(recurrence.ownerId, ctx.ownerId)));
    if (!r) throw new UseCaseError("Recorrência não encontrada", "NOT_FOUND");
    const endsOn = input.endsOn ?? today;
    await tx.update(recurrence).set({ endsOn, active: false }).where(eq(recurrence.id, r.id));
    await dropFuturePlanned(tx, ctx.ownerId, r.id, endsOn, true);
    await audit(tx, ctx.ownerId, "recurrence", r.id, "end", r, { endsOn });
  });
}

async function dropFuturePlanned(tx: Q, ownerId: string, recurrenceId: string, from: LocalDate, exclusive = false) {
  const rows = await tx
    .select({ id: entry.id, date: entry.date })
    .from(entry)
    .where(and(eq(entry.recurrenceId, recurrenceId), eq(entry.ownerId, ownerId), eq(entry.status, "planned"), isNull(entry.deletedAt), gte(entry.date, from)));
  const ids = rows.filter((r) => !exclusive || compare(r.date, from) > 0).map((r) => r.id);
  if (ids.length) await tx.delete(entry).where(inArray(entry.id, ids));
}

/** Horizonte comum: fim da última parcela ativa, com mínimo de 3 ciclos (RN-07.1). */
export async function currentHorizon(q: Q, ownerId: string, today: LocalDate) {
  const [row] = await q
    .select({ last: max(entry.date) })
    .from(entry)
    .innerJoin(installmentPlan, eq(installmentPlan.id, entry.installmentPlanId))
    .where(and(eq(entry.ownerId, ownerId), eq(entry.status, "planned"), isNull(entry.deletedAt)));
  return horizonEnd(today, row?.last ?? null);
}

/**
 * Gera os previstos que faltam até o horizonte (idempotente). Ocorrências já existentes
 * (previstas, confirmadas ou descartadas) não são recriadas.
 */
export async function generatePlanned(ctx: Ctx) {
  const today = todayOf(ctx);
  return ctx.db.transaction(async (tx) => {
    await lockOwner(tx, ctx.ownerId);
    const horizon = await currentHorizon(tx, ctx.ownerId, today);
    const cal = await calendarFor(tx, ctx.ownerId);
    const recs = await tx.select().from(recurrence).where(and(eq(recurrence.ownerId, ctx.ownerId), eq(recurrence.active, true)));
    let created = 0;
    for (const r of recs) {
      const existing = await tx.select({ date: entry.recurrenceDate }).from(entry).where(eq(entry.recurrenceId, r.id));
      const have = new Set(existing.map((e) => e.date));
      const from = compare(r.startsOn, cycleOf(today).start) > 0 ? r.startsOn : cycleOf(today).start;
      const dates = occurrences(
        { frequency: r.frequency, day: r.day, weekday: r.weekday, businessDayRule: r.businessDayRule, startsOn: r.startsOn, endsOn: r.endsOn, maxOccurrences: r.maxOccurrences },
        from,
        horizon,
        cal,
      );
      const amount = expectedAmount(r.amountMode, r.amountCents, r.amountMode === "variable" ? await lastReals(tx, r.id) : []);
      const template = r.entryTemplate as Template;
      // RN-07.2: em recorrência variável, os previstos futuros acompanham a média dos últimos reais
      if (r.amountMode === "variable") {
        const future = await tx
          .select({ id: entry.id })
          .from(entry)
          .where(and(eq(entry.recurrenceId, r.id), eq(entry.status, "planned"), isNull(entry.deletedAt), gte(entry.date, today)));
        for (const f of future) await rescale(tx, f.id, amount);
      }
      for (const d of dates) {
        if (have.has(d)) continue;
        const c = await cycleForEntry(tx, ctx.ownerId, d, r.isSalary);
        if (c.status === "closed") continue;
        const invoices = new Map<string, string | null>();
        const lineAccounts = await tx.select({ id: ledgerAccount.id, archived: ledgerAccount.archived }).from(ledgerAccount).where(and(inArray(ledgerAccount.id, template.lines.map((l) => l.accountId)), eq(ledgerAccount.ownerId, ctx.ownerId)));
        if (lineAccounts.length !== new Set(template.lines.map((l) => l.accountId)).size || lineAccounts.some((a) => a.archived)) break;
        for (const line of template.lines) {
          const [acc] = await tx.select({ subtype: ledgerAccount.subtype }).from(ledgerAccount).where(eq(ledgerAccount.id, line.accountId));
          invoices.set(line.accountId, acc?.subtype === "credit_card" ? (await invoiceForDate(tx, ctx.ownerId, line.accountId, d, cal)).id : null);
        }
        await insertEntry(
          tx,
          ctx.ownerId,
          { date: d, cycleId: c.id, description: r.description, status: "planned", source: "generated", recurrenceId: r.id, recurrenceDate: d, isSalary: r.isSalary },
          draftFromTemplate(template, amount, (acc) => invoices.get(acc) ?? null),
        );
        created++;
      }
    }
    return { created, horizon };
  });
}

/** Valores reais (confirmados) mais recentes de uma recorrência, do mais antigo ao mais novo. */
async function lastReals(q: Q, recurrenceId: string): Promise<number[]> {
  const rows = await q
    .select({ id: entry.id })
    .from(entry)
    .where(and(eq(entry.recurrenceId, recurrenceId), eq(entry.status, "confirmed"), isNull(entry.deletedAt)))
    .orderBy(desc(entry.date))
    .limit(3);
  if (!rows.length) return [];
  const ps = await q.select().from(posting).where(inArray(posting.entryId, rows.map((r) => r.id)));
  return rows
    .map((r) => ps.filter((p) => p.entryId === r.id && p.amountCents > 0).reduce((a, p) => a + p.amountCents, 0))
    .reverse();
}

export async function listRecurrences(ctx: Ctx) {
  return ctx.db.select().from(recurrence).where(eq(recurrence.ownerId, ctx.ownerId)).orderBy(asc(recurrence.description));
}
