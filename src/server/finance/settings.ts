import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { auditLog, categorizationRule, holiday, ledgerAccount, posting, userSettings } from "@/infra/db/schema";
import { bankHolidaySuggestions } from "@/domain/dates/calendar";
import { isLocalDate, parts } from "@/domain/dates/dates";
import { audit, ownAccount, todayOf, UseCaseError, type Ctx } from "./ctx";

/** Categorias: dois níveis; essencial na subcategoria. */
export const categoryInput = z.object({
  name: z.string().trim().min(1).max(60),
  kind: z.enum(["expense", "income"]),
  parentId: z.string().uuid().nullable().optional(),
  isEssential: z.boolean().default(false),
});

export async function createCategory(ctx: Ctx, raw: z.input<typeof categoryInput>) {
  const v = categoryInput.parse(raw);
  return ctx.db.transaction(async (tx) => {
    if (v.parentId) {
      const parent = await ownAccount(tx, ctx.ownerId, v.parentId, ["category"]);
      if (parent.parentId) throw new UseCaseError("Só dois níveis de categoria");
      if (parent.kind !== v.kind) throw new UseCaseError("Tipo diferente da categoria-mãe");
    }
    const [row] = await tx
      .insert(ledgerAccount)
      .values({ ownerId: ctx.ownerId, kind: v.kind, subtype: "category", name: v.name, parentId: v.parentId ?? null, isEssential: v.parentId ? v.isEssential : false })
      .returning();
    await audit(tx, ctx.ownerId, "category", row!.id, "create", null, v);
    return row!;
  });
}

export async function updateCategory(ctx: Ctx, raw: { categoryId: string; name?: string; isEssential?: boolean; archived?: boolean }) {
  const v = z.object({ categoryId: z.string().uuid(), name: z.string().trim().min(1).max(60).optional(), isEssential: z.boolean().optional(), archived: z.boolean().optional() }).parse(raw);
  return ctx.db.transaction(async (tx) => {
    const [cat] = await tx.select().from(ledgerAccount).where(and(eq(ledgerAccount.id, v.categoryId), eq(ledgerAccount.ownerId, ctx.ownerId), eq(ledgerAccount.subtype, "category")));
    if (!cat) throw new UseCaseError("Categoria não encontrada", "NOT_FOUND");
    const patch: Partial<typeof cat> = {};
    if (v.name) patch.name = v.name;
    if (v.isEssential !== undefined && cat.parentId) patch.isEssential = v.isEssential;
    if (v.archived !== undefined) patch.archived = v.archived;
    await tx.update(ledgerAccount).set(patch).where(eq(ledgerAccount.id, cat.id));
    await audit(tx, ctx.ownerId, "category", cat.id, "update", cat, patch);
  });
}

/** Regras de categorização. */
export const ruleInput = z.object({ pattern: z.string().trim().min(2).max(60), categoryId: z.string().uuid(), priority: z.number().int().min(1).max(1000).default(100) });

export async function createRule(ctx: Ctx, raw: z.input<typeof ruleInput>) {
  const v = ruleInput.parse(raw);
  const cat = await ownAccount(ctx.db, ctx.ownerId, v.categoryId, ["category"]);
  if (!cat.parentId) throw new UseCaseError("Escolha uma subcategoria");
  const [row] = await ctx.db.insert(categorizationRule).values({ ownerId: ctx.ownerId, pattern: v.pattern, categoryAccountId: cat.id, priority: v.priority }).returning();
  return row!;
}

export async function setRuleActive(ctx: Ctx, raw: { ruleId: string; active: boolean }) {
  const v = z.object({ ruleId: z.string().uuid(), active: z.boolean() }).parse(raw);
  await ctx.db.update(categorizationRule).set({ active: v.active }).where(and(eq(categorizationRule.id, v.ruleId), eq(categorizationRule.ownerId, ctx.ownerId)));
}

export async function deleteRule(ctx: Ctx, ruleId: string) {
  await ctx.db.delete(categorizationRule).where(and(eq(categorizationRule.id, z.string().uuid().parse(ruleId)), eq(categorizationRule.ownerId, ctx.ownerId)));
}

export async function listRules(ctx: Ctx) {
  return ctx.db
    .select({ id: categorizationRule.id, pattern: categorizationRule.pattern, priority: categorizationRule.priority, active: categorizationRule.active, category: ledgerAccount.name })
    .from(categorizationRule)
    .innerJoin(ledgerAccount, eq(ledgerAccount.id, categorizationRule.categoryAccountId))
    .where(eq(categorizationRule.ownerId, ctx.ownerId))
    .orderBy(asc(categorizationRule.priority), asc(categorizationRule.pattern));
}

/** Feriados extras (RN-04). */
export async function addHoliday(ctx: Ctx, raw: { date: string; name: string }) {
  const v = z.object({ date: z.string().refine(isLocalDate), name: z.string().trim().min(1).max(60) }).parse(raw);
  await ctx.db.insert(holiday).values({ ownerId: ctx.ownerId, date: v.date, name: v.name }).onConflictDoUpdate({ target: [holiday.ownerId, holiday.date], set: { name: v.name } });
}

export async function removeHoliday(ctx: Ctx, holidayId: string) {
  await ctx.db.delete(holiday).where(and(eq(holiday.id, z.string().uuid().parse(holidayId)), eq(holiday.ownerId, ctx.ownerId)));
}

/** Sugere Carnaval e Corpus Christi do ano (dias sem expediente bancário). */
export async function addBankHolidays(ctx: Ctx, year?: number) {
  const y = year ?? parts(todayOf(ctx)).year;
  for (const h of [...bankHolidaySuggestions(y), ...bankHolidaySuggestions(y + 1)]) await addHoliday(ctx, h);
}

export async function listHolidays(ctx: Ctx) {
  return ctx.db.select().from(holiday).where(eq(holiday.ownerId, ctx.ownerId)).orderBy(asc(holiday.date));
}

export const preferencesInput = z.object({ reserveMonths: z.number().int().min(1).max(36), relativeIncomeCents: z.number().int().min(0).max(100_000_000) });

export async function updatePreferences(ctx: Ctx, raw: z.input<typeof preferencesInput>) {
  const v = preferencesInput.parse(raw);
  await ctx.db.update(userSettings).set(v).where(eq(userSettings.ownerId, ctx.ownerId));
  await audit(ctx.db, ctx.ownerId, "user_settings", ctx.ownerId, "update", null, v);
}

/** Categorias sem uso podem ser apagadas; com uso, só arquivadas. */
export async function categoryUsage(ctx: Ctx, categoryId: string) {
  const [row] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(posting).where(and(eq(posting.ledgerAccountId, categoryId), eq(posting.ownerId, ctx.ownerId)));
  return row?.n ?? 0;
}

export async function recentAudit(ctx: Ctx, limit = 50) {
  return ctx.db.select().from(auditLog).where(eq(auditLog.ownerId, ctx.ownerId)).orderBy(sql`${auditLog.at} desc`).limit(limit);
}

