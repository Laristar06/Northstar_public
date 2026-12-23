import { and, eq, sql } from "drizzle-orm";
import type { Db, Tx } from "@/infra/db/client";
import { auditLog, cycle, holiday, ledgerAccount, userSettings } from "@/infra/db/schema";
import { makeCalendar, type Calendar } from "@/domain/dates/calendar";
import { cycleOf, salaryCycle, type Cycle } from "@/domain/dates/cycles";
import { today as todayInSaoPaulo, type LocalDate } from "@/domain/dates/dates";

/**
 * Contexto de todo caso de uso: (1) valida com Zod, (2) filtra por owner_id,
 * (3) executa numa transação e (4) grava auditoria quando aplicável.
 */
export type Ctx = { db: Db; ownerId: string; today?: LocalDate };
export type Q = Db | Tx;

export class UseCaseError extends Error {
  constructor(message: string, readonly code: "NOT_FOUND" | "INVALID" | "CLOSED" | "CONFLICT" = "INVALID") {
    super(message);
  }
}

export function todayOf(ctx: Ctx): LocalDate {
  return ctx.today ?? todayInSaoPaulo();
}

export async function audit(q: Q, ownerId: string, entity: string, entityId: string, action: string, before: unknown, after: unknown, reason?: string) {
  await q.insert(auditLog).values({ ownerId, entity, entityId, action, before: before ?? null, after: after ?? null, reason: reason ?? null });
}

export async function calendarFor(q: Q, ownerId: string): Promise<Calendar> {
  const extras = await q.select({ date: holiday.date }).from(holiday).where(eq(holiday.ownerId, ownerId));
  return makeCalendar(extras.map((h) => h.date));
}

/** Ciclo do banco para um período (cria se não existir). */
export async function ensureCycle(q: Q, ownerId: string, c: Cycle): Promise<{ id: string; status: "open" | "closed" }> {
  const [existing] = await q
    .select({ id: cycle.id, status: cycle.status })
    .from(cycle)
    .where(and(eq(cycle.ownerId, ownerId), eq(cycle.startDate, c.start)));
  if (existing) return existing;
  const [created] = await q
    .insert(cycle)
    .values({ ownerId, startDate: c.start, endDate: c.end })
    .onConflictDoNothing()
    .returning({ id: cycle.id, status: cycle.status });
  if (created) return created;
  const [again] = await q.select({ id: cycle.id, status: cycle.status }).from(cycle).where(and(eq(cycle.ownerId, ownerId), eq(cycle.startDate, c.start)));
  return again!;
}

/** Ciclo de competência de um lançamento (considera salário antecipado). */
export async function cycleForEntry(q: Q, ownerId: string, date: LocalDate, isSalary: boolean) {
  const cal = isSalary ? await calendarFor(q, ownerId) : null;
  return ensureCycle(q, ownerId, isSalary && cal ? salaryCycle(date, cal) : cycleOf(date));
}

export async function settingsOf(q: Q, ownerId: string) {
  const [s] = await q.select().from(userSettings).where(eq(userSettings.ownerId, ownerId));
  return s ?? null;
}

export type AccountRow = typeof ledgerAccount.$inferSelect;

/** Conta do dono — nunca confie num id vindo do cliente sem esta checagem. */
export async function ownAccount(q: Q, ownerId: string, id: string, subtypes?: readonly AccountRow["subtype"][]): Promise<AccountRow> {
  const [acc] = await q.select().from(ledgerAccount).where(and(eq(ledgerAccount.id, id), eq(ledgerAccount.ownerId, ownerId)));
  if (!acc) throw new UseCaseError("Conta não encontrada", "NOT_FOUND");
  if (subtypes && !subtypes.includes(acc.subtype)) throw new UseCaseError("Tipo de conta inválido para esta operação");
  if (acc.archived) throw new UseCaseError("Conta arquivada");
  return acc;
}

export async function systemAccount(q: Q, ownerId: string, subtype: AccountRow["subtype"], name?: string): Promise<AccountRow> {
  const rows = await q.select().from(ledgerAccount).where(and(eq(ledgerAccount.ownerId, ownerId), eq(ledgerAccount.subtype, subtype)));
  const found = name ? rows.find((r) => r.name === name) : rows[0];
  if (!found) throw new UseCaseError(`Conta do sistema ausente: ${name ?? subtype}`, "NOT_FOUND");
  return found;
}

/**
 * Trava por dona dentro da transação (auditoria nº 2): a atualização diária roda em paralelo
 * no layout e na página (e na rotina); sem a trava, a sobra do familiar e os previstos duplicavam.
 */
export async function lockOwner(q: Q, ownerId: string) {
  await q.execute(sql`select pg_advisory_xact_lock(hashtext(${ownerId}))`);
}
