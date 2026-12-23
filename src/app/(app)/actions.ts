"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { parseBRL, MoneyError } from "@/domain/money/money";
import { appContext } from "@/server/app-context";
import { UseCaseError } from "@/server/finance/ctx";
import * as accounts from "@/server/finance/accounts";
import * as cycles from "@/server/finance/cycles";
import * as entries from "@/server/finance/entries";
import * as envelopes from "@/server/finance/envelopes";
import * as imports from "@/server/finance/imports";
import * as invoices from "@/server/finance/invoices";
import * as people from "@/server/finance/people";
import * as recurrences from "@/server/finance/recurrences";
import * as settings from "@/server/finance/settings";
import { entryDetail } from "@/server/finance/queries";
import { auth } from "@/server/auth";
import { completeRotation, RotationError, startRotation } from "@/server/security/two-factor-rotation";
import { db } from "@/infra/db/client";
import { allowAttempt } from "@/server/security/limit";

/** Ações que conferem a senha: 5 tentativas a cada 15 min por usuária (auditoria nº 2). */
async function guardPassword(userId: string) {
  if (!(await allowAttempt(await db(), `action:${userId}:password`))) throw new UseCaseError("Muitas tentativas. Aguarde 15 minutos.");
}

export type ActionState = { ok: boolean; error?: string; message?: string; data?: unknown } | null;

/** Erros conhecidos viram mensagem para a tela; o resto é registrado e vira mensagem genérica. */
function fail(e: unknown): ActionState {
  if (e instanceof UseCaseError || e instanceof MoneyError || e instanceof RotationError) return { ok: false, error: e.message };
  if (e instanceof ZodError) return { ok: false, error: e.issues[0]?.message ?? "Dados inválidos" };
  if (e && typeof e === "object" && "digest" in e) throw e; // redirect/notFound do Next
  const cause = (e as { cause?: { message?: string } })?.cause?.message ?? "";
  if (/fechado/i.test(cause)) return { ok: false, error: "Esse ciclo está fechado. Reabra para alterar." };
  if (/passam do valor/i.test(cause)) return { ok: false, error: "A soma dos estornos não pode passar do valor da compra." };
  const err = e as { name?: string; code?: string; cause?: { code?: string } };
  console.error("[northstar] ação falhou", err?.name, err?.code ?? err?.cause?.code);
  return { ok: false, error: "Não foi possível concluir. Tente de novo." };
}

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v.trim() : "";
};
const opt = (f: FormData, k: string) => str(f, k) || undefined;
const money = (f: FormData, k: string) => parseBRL(str(f, k)) as number;
const optMoney = (f: FormData, k: string) => (str(f, k) ? money(f, k) : undefined);
const int = (f: FormData, k: string) => (str(f, k) ? Number.parseInt(str(f, k), 10) : undefined);
const bool = (f: FormData, k: string) => f.get(k) === "on" || f.get(k) === "true";

function refresh() {
  revalidatePath("/", "layout");
}

async function run(fn: (ctx: Awaited<ReturnType<typeof appContext>>) => Promise<string | void>): Promise<ActionState> {
  try {
    const ctx = await appContext();
    const message = await fn(ctx);
    refresh();
    return { ok: true, message: message || "Pronto." };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Movimentações ----------

export async function createEntryAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    const type = str(f, "type");
    const base = { date: str(f, "date"), description: str(f, "description") || undefined, notes: opt(f, "notes") ?? null, amountCents: money(f, "amount") };
    const split = bool(f, "split") ? { myPercent: Number(str(f, "myPercent") || 50), settleMode: (str(f, "settleMode") || "item") as "item" | "cycle" } : null;
    let input: entries.EntryInput;
    switch (type) {
      case "expense":
        input = { ...base, type, description: str(f, "description"), categoryId: str(f, "categoryId"), sourceId: str(f, "sourceId"), split, installments: int(f, "installments") ?? 1 };
        break;
      case "expense_by_partner":
        input = { ...base, type, description: str(f, "description"), categoryId: str(f, "categoryId"), split: split ?? { myPercent: 50, settleMode: "cycle" }, installments: int(f, "installments") ?? 1 };
        break;
      case "income":
        input = { ...base, type, description: str(f, "description"), categoryId: str(f, "categoryId"), accountId: str(f, "accountId"), isSalary: bool(f, "isSalary") };
        break;
      case "transfer":
        input = { ...base, type, fromId: str(f, "fromId"), toId: str(f, "toId") };
        break;
      case "card_payment":
        input = { ...base, type, fromId: str(f, "fromId"), invoiceId: str(f, "invoiceId") };
        break;
      case "refund":
        input = { ...base, type, originalEntryId: str(f, "originalEntryId") };
        break;
      case "relative_in":
        input = { ...base, type, accountId: str(f, "accountId"), myIncomeCents: optMoney(f, "myIncome") };
        break;
      case "relative_out":
        input = { ...base, type, description: str(f, "description") || "Pagamento com dinheiro do familiar", accountId: str(f, "accountId") };
        break;
      case "relative_return":
        input = { ...base, type };
        break;
      case "settlement":
        input = { ...base, type, accountId: str(f, "accountId"), direction: str(f, "direction") === "pay" ? "pay" : "receive" };
        break;
      default:
        throw new UseCaseError("Tipo de movimentação inválido");
    }
    const ids = await entries.createEntry(ctx, input);
    // No cartão, informa a fatura em que a compra cai (sem aviso de incerteza)
    const detail = input.type === "expense" ? await entryDetail(ctx, ids[0]!) : null;
    const due = detail?.invoices[0]?.dueDate;
    const where = due ? ` Cai na fatura que vence em ${due.slice(8, 10)}/${due.slice(5, 7)}.` : "";
    return (ids.length > 1 ? `${ids.length} parcelas lançadas.` : "Lançado.") + where;
  });
}

export async function editEntryAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await entries.editEntry(ctx, {
      entryId: str(f, "entryId"),
      description: opt(f, "description"),
      notes: f.has("notes") ? str(f, "notes") || null : undefined,
      categoryId: opt(f, "categoryId"),
      date: opt(f, "date"),
      amountCents: optMoney(f, "amount"),
    });
    if (bool(f, "createRule") && opt(f, "categoryId")) {
      await settings.createRule(ctx, { pattern: str(f, "rulePattern"), categoryId: str(f, "categoryId") });
      return "Salvo. Regra criada para as próximas importações.";
    }
    return "Salvo.";
  });
}

export async function deleteEntryAction(_: ActionState, f: FormData): Promise<ActionState> {
  const r = await run(async (ctx) => {
    await entries.deleteEntry(ctx, { entryId: str(f, "entryId"), reason: opt(f, "reason") });
  });
  if (r?.ok) redirect("/movimentacoes");
  return r;
}

export async function confirmPlannedAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await entries.confirmPlanned(ctx, { entryId: str(f, "entryId"), amountCents: optMoney(f, "amount"), date: opt(f, "date") });
    return "Confirmado.";
  });
}

export async function discardPlannedAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await entries.discardPlanned(ctx, { entryId: str(f, "entryId") });
    return "Descartado.";
  });
}

/** "Começar o ciclo" (F2a): paga a fatura prevista com um toque. */
export async function payInvoiceAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    const invoiceId = str(f, "invoiceId");
    const list = await invoices.openInvoices(ctx.db, ctx.ownerId);
    const inv = list.find((i) => i.id === invoiceId);
    if (!inv) throw new UseCaseError("Fatura não encontrada");
    const rules = await invoices.cardRules(ctx.db, inv.cardAccountId);
    const from = opt(f, "fromId") ?? rules.paymentAccountId;
    if (!from) throw new UseCaseError("Cartão sem conta de pagamento");
    await entries.createEntry(ctx, { type: "card_payment", date: opt(f, "date") ?? inv.plannedPaymentDate, amountCents: optMoney(f, "amount") ?? inv.outstandingCents, fromId: from, invoiceId });
    return "Fatura paga.";
  });
}

// ---------- Importação ----------

export async function importAction(_: ActionState, f: FormData): Promise<ActionState> {
  try {
    const ctx = await appContext();
    const file = f.get("file");
    if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Escolha um arquivo" };
    if (file.size > 2 * 1024 * 1024) return { ok: false, error: "Arquivo maior que 2 MB" };
    const bytes = new Uint8Array(await file.arrayBuffer());
    const summary = await imports.importStatement(ctx, { accountId: str(f, "accountId"), format: str(f, "format") as "ofx" }, bytes);
    refresh();
    return { ok: true, message: `${summary.total} linhas: ${summary.created} novas, ${summary.matched} conciliadas, ${summary.review} para revisão, ${summary.duplicates} repetidas.`, data: summary };
  } catch (e) {
    return fail(e);
  }
}

export async function resolveReviewAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    const action = str(f, "action");
    const lineId = str(f, "lineId");
    if (action === "categorize") await imports.resolveReview(ctx, { action, lineId, categoryId: str(f, "categoryId"), createRule: bool(f, "createRule"), pattern: opt(f, "pattern") });
    else if (action === "link") await imports.resolveReview(ctx, { action, lineId, entryId: str(f, "entryId") });
    else if (action === "ignore") await imports.resolveReview(ctx, { action, lineId });
    else if (action === "reclassify")
      await imports.resolveReview(ctx, {
        action,
        lineId,
        as: str(f, "as") as "income",
        categoryId: opt(f, "categoryId"),
        counterpartId: opt(f, "counterpartId"),
        originalEntryId: opt(f, "originalEntryId"),
        invoiceId: opt(f, "invoiceId"),
        isSalary: bool(f, "isSalary"),
      });
    else throw new UseCaseError("Ação inválida");
    return "Revisado.";
  });
}

// ---------- Contas, cartões, faturas ----------

export async function createAccountAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await accounts.createBankAccount(ctx, { name: str(f, "name"), institution: str(f, "institution"), subtype: str(f, "subtype") as "bank", openingCents: optMoney(f, "opening") ?? 0, openingDate: str(f, "openingDate"), holdsThirdParty: bool(f, "holdsThirdParty") });
    return "Conta criada.";
  });
}

export async function createCardAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await accounts.createCard(ctx, {
      name: str(f, "name"),
      paymentAccountId: str(f, "paymentAccountId"),
      dueDay: int(f, "dueDay")!,
      closingOffset: int(f, "closingOffset")!,
      closingOffsetUnit: str(f, "closingOffsetUnit") as "business_days",
      dueAdjustment: (opt(f, "dueAdjustment") ?? "next") as "next",
      plannedPaymentRule: (opt(f, "plannedPaymentRule") ?? "on_due") as "on_due",
      plannedPaymentDay: int(f, "plannedPaymentDay") ?? null,
      closingDayGoesToNext: !bool(f, "closingDayInCurrent"),
      creditLimitCents: optMoney(f, "creditLimit") ?? null,
      openingDebtCents: optMoney(f, "openingDebt") ?? 0,
      openingDate: str(f, "openingDate"),
    });
    return "Cartão criado.";
  });
}

export async function snapshotAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    const r = await accounts.addSnapshot(ctx, { accountId: str(f, "accountId"), date: str(f, "date"), balanceCents: money(f, "balance") });
    if (r.yieldCents) return `Saldo registrado. Rendimento de ${(r.yieldCents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}.`;
    return r.differenceCents === 0 ? "Saldo confere com o Northstar." : `Diferença de ${(r.differenceCents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} em relação ao Northstar.`;
  });
}

export async function updateInvoiceAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await invoices.updateInvoice(ctx, {
      invoiceId: str(f, "invoiceId"),
      closingDateActual: f.has("closingDateActual") ? str(f, "closingDateActual") || null : undefined,
      dueDate: opt(f, "dueDate"),
      plannedPaymentDate: opt(f, "plannedPaymentDate"),
      status: opt(f, "status") as "open" | undefined,
    });
    return "Fatura atualizada.";
  });
}

export async function archiveAccountAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await accounts.renameOrArchiveAccount(ctx, { accountId: str(f, "accountId"), name: opt(f, "name"), archived: f.has("archived") ? bool(f, "archived") : undefined });
  });
}

// ---------- Planejamento ----------

export async function createRecurrenceAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    const id = opt(f, "recurrenceId");
    const input = {
      description: str(f, "description"),
      type: str(f, "type") as "expense",
      amountMode: (str(f, "amountMode") || "fixed") as "fixed",
      amountCents: money(f, "amount"),
      frequency: (str(f, "frequency") || "monthly") as "monthly",
      day: int(f, "day") ?? null,
      weekday: int(f, "weekday") ?? null,
      businessDayRule: (opt(f, "businessDayRule") ?? "none") as "none",
      isSalary: bool(f, "isSalary"),
      startsOn: str(f, "startsOn"),
      endsOn: opt(f, "endsOn") ?? null,
      maxOccurrences: int(f, "maxOccurrences") ?? null,
      categoryId: opt(f, "categoryId") ?? null,
      sourceAccountId: str(f, "sourceAccountId"),
      targetAccountId: opt(f, "targetAccountId") ?? null,
      split: bool(f, "split") ? { myPercent: Number(str(f, "myPercent") || 50), settleMode: (str(f, "settleMode") || "item") as "item" } : null,
    };
    if (id) await recurrences.updateRecurrence(ctx, id, input);
    else await recurrences.createRecurrence(ctx, input);
    return id ? "Recorrência atualizada (só os previstos futuros mudam)." : "Recorrência criada.";
  });
}

export async function endRecurrenceAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await recurrences.endRecurrence(ctx, { recurrenceId: str(f, "recurrenceId"), endsOn: opt(f, "endsOn") });
    return "Recorrência encerrada.";
  });
}

export async function createEnvelopeAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await envelopes.createEnvelope(ctx, { name: str(f, "name"), accountId: opt(f, "accountId") ?? null, categoryIds: f.getAll("categoryIds").map(String), amountCents: money(f, "amount"), startedOn: str(f, "startedOn") });
    return "Envelope criado.";
  });
}

export async function envelopeAmountAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await envelopes.setEnvelopeAmount(ctx, { envelopeId: str(f, "envelopeId"), amountCents: money(f, "amount"), fromCycleStart: str(f, "fromCycleStart") });
    return "Valor atualizado a partir do ciclo escolhido.";
  });
}

// ---------- Pessoas ----------

export async function releaseSurplusAction(_: ActionState): Promise<ActionState> {
  return run(async (ctx) => {
    await people.releaseSurplusNow(ctx);
    return "Sobra liberada como Ajuda familiar.";
  });
}

export async function settlePartnerAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    const ids = f.getAll("postingIds").map(String).filter(Boolean);
    const r = await people.settlePartner(ctx, { date: str(f, "date"), accountId: str(f, "accountId"), postingIds: ids.length ? ids : undefined, cycleStart: opt(f, "cycleStart") });
    return `Acerto registrado (${(Math.abs(r.netCents) / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}).`;
  });
}

// ---------- Ciclos ----------

export async function closeCycleAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await cycles.closeCycle(ctx, { cycleId: str(f, "cycleId") });
    return "Ciclo fechado.";
  });
}

export async function reopenCycleAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await cycles.reopenCycle(ctx, { cycleId: str(f, "cycleId"), reason: str(f, "reason") });
    return "Ciclo reaberto. Exporte um backup antes de alterar (Configurações › Dados).";
  });
}

// ---------- Configurações ----------

export async function createCategoryAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await settings.createCategory(ctx, { name: str(f, "name"), kind: str(f, "kind") as "expense", parentId: opt(f, "parentId") ?? null, isEssential: bool(f, "isEssential") });
    return "Categoria criada.";
  });
}

export async function updateCategoryAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await settings.updateCategory(ctx, { categoryId: str(f, "categoryId"), name: opt(f, "name"), isEssential: f.has("isEssentialField") ? bool(f, "isEssential") : undefined, archived: f.has("archived") ? bool(f, "archived") : undefined });
  });
}

export async function ruleAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    const op = str(f, "op");
    if (op === "create") await settings.createRule(ctx, { pattern: str(f, "pattern"), categoryId: str(f, "categoryId"), priority: int(f, "priority") ?? 100 });
    else if (op === "toggle") await settings.setRuleActive(ctx, { ruleId: str(f, "ruleId"), active: bool(f, "active") });
    else if (op === "delete") await settings.deleteRule(ctx, str(f, "ruleId"));
  });
}

export async function holidayAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    const op = str(f, "op");
    if (op === "add") await settings.addHoliday(ctx, { date: str(f, "date"), name: str(f, "name") });
    else if (op === "remove") await settings.removeHoliday(ctx, str(f, "holidayId"));
    else if (op === "bank") await settings.addBankHolidays(ctx);
  });
}

export async function preferencesAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await settings.updatePreferences(ctx, { reserveMonths: int(f, "reserveMonths") ?? 6, relativeIncomeCents: optMoney(f, "relativeIncome") ?? 0 });
  });
}

export async function renamePersonAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await people.renamePerson(ctx, { personId: str(f, "personId"), name: str(f, "name") });
  });
}

// ---------- Segurança ----------

export async function revokeSessionAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async () => {
    const a = await auth();
    const h = await headers();
    const target = (await a.api.listSessions({ headers: h })).find((x) => x.id === str(f, "sessionId"));
    if (!target) throw new UseCaseError("Sessão não encontrada");
    await a.api.revokeSession({ body: { token: target.token }, headers: h });
    return "Sessão encerrada.";
  });
}

export async function revokeOtherSessionsAction(_: ActionState): Promise<ActionState> {
  return run(async () => {
    const a = await auth();
    await a.api.revokeOtherSessions({ headers: await headers() });
    return "Outras sessões encerradas.";
  });
}

export async function changePasswordAction(_: ActionState, f: FormData): Promise<ActionState> {
  return run(async (ctx) => {
    await guardPassword(ctx.user.id);
    const next = str(f, "newPassword");
    if (next !== str(f, "confirm")) throw new UseCaseError("A confirmação não confere");
    const a = await auth();
    try {
      await a.api.changePassword({ body: { currentPassword: str(f, "currentPassword"), newPassword: next, revokeOtherSessions: true }, headers: await headers() });
    } catch (e) {
      const msg = (e as { body?: { code?: string } })?.body?.code;
      throw new UseCaseError(msg === "PASSWORD_COMPROMISED" ? "Essa senha apareceu em vazamentos. Escolha outra." : msg === "PASSWORD_TOO_SHORT" ? "Use pelo menos 12 caracteres." : "Senha atual incorreta.");
    }
    return "Senha alterada. As outras sessões foram encerradas.";
  });
}

/** Troca do autenticador sem desligar o 2FA (correção da auditoria nº 1). */
export async function startRotationAction(_: ActionState, f: FormData): Promise<ActionState> {
  try {
    const ctx = await appContext();
    await guardPassword(ctx.user.id);
    const a = await auth();
    const h = await headers();
    const session = await a.api.getSession({ headers: h });
    if (!session) redirect("/entrar");
    const r = await startRotation({ db: await db(), auth: a }, ctx.user, h, str(f, "password"), new Date(session.session.createdAt));
    return { ok: true, data: r };
  } catch (e) {
    return fail(e);
  }
}

export async function completeRotationAction(_: ActionState, f: FormData): Promise<ActionState> {
  try {
    const ctx = await appContext();
    const a = await auth();
    const session = await a.api.getSession({ headers: await headers() });
    if (!session) redirect("/entrar");
    const r = await completeRotation({ db: await db(), auth: a }, ctx.user, session.session.token, str(f, "code").replace(/\s/g, ""));
    return { ok: true, data: r, message: "Autenticador trocado. Outras sessões e dispositivos confiáveis foram encerrados." };
  } catch (e) {
    return fail(e);
  }
}

export async function regenerateBackupCodesAction(_: ActionState, f: FormData): Promise<ActionState> {
  try {
    const ctx = await appContext();
    await guardPassword(ctx.user.id);
    const a = await auth();
    const r = await a.api.generateBackupCodes({ body: { password: str(f, "password") }, headers: await headers() });
    return { ok: true, data: { backupCodes: r.backupCodes }, message: "Códigos novos gerados. Os antigos deixaram de valer." };
  } catch (e) {
    if (e instanceof UseCaseError) return { ok: false, error: e.message };
    if (e instanceof Error && !("digest" in e)) return { ok: false, error: "Senha incorreta." };
    return fail(e);
  }
}
