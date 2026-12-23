import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/infra/db/client";
import { categorizationRule, cycle, entry, holiday, person, posting } from "@/infra/db/schema";
import { owner } from "@/test/fixtures";
import { testDb } from "@/test/harness";
import { addSnapshot, renameOrArchiveAccount, updateCardRules } from "./accounts";
import { closeCycle, reopenCycle } from "./cycles";
import { createEntry, confirmPlanned } from "./entries";
import { createEnvelope, setEnvelopeAmount } from "./envelopes";
import { importStatement, resolveReview, reviewQueue } from "./imports";
import { listInvoices, updateInvoice } from "./invoices";
import { renamePerson, runSurplusRelease, settlePartner, partnerView } from "./people";
import { listEntries } from "./queries";
import { createRecurrence, endRecurrence, generatePlanned } from "./recurrences";
import { createRule, deleteRule, removeHoliday, setRuleActive, updateCategory, addHoliday } from "./settings";

/** Regressões das correções da auditoria nº 2 e isolamento por dona nos módulos secundários. */
let db: Db;
beforeAll(async () => {
  db = await testDb();
});

const enc = (s: string) => new TextEncoder().encode(s);

describe("concorrência da atualização diária (race)", () => {
  it("execuções simultâneas não duplicam sobra do familiar nem previstos", async () => {
    const o = await owner(db, "2026-12-08");
    await createEntry(o.ctx, { type: "relative_in", date: "2026-12-08", amountCents: 100000, accountId: o.accounts.nubank, myIncomeCents: 0 });
    await createRecurrence(o.ctx, { description: "Aluguel", type: "pay_partner", amountMode: "fixed", amountCents: 60000, frequency: "monthly", day: 10, startsOn: "2026-12-01", sourceAccountId: o.accounts.principal });
    const next = o.at("2026-12-09");
    await Promise.all([runSurplusRelease(next), runSurplusRelease(next), generatePlanned(next), generatePlanned(next)]);
    const releases = await db.select().from(entry).where(and(eq(entry.ownerId, o.ctx.ownerId), eq(entry.kind, "surplus_release")));
    expect(releases).toHaveLength(1);
    const rent = (await listEntries(next, { tab: "planned" })).filter((e) => e.description === "Aluguel");
    expect(new Set(rent.map((e) => e.date)).size).toBe(rent.length);
  });

  it("confirmar um previsto com a data do banco não recria a ocorrência", async () => {
    const o = await owner(db, "2026-11-12");
    await createRecurrence(o.ctx, { description: "Energia", type: "expense", amountMode: "variable", amountCents: 14500, frequency: "monthly", day: 15, startsOn: "2026-11-01", categoryId: o.cat.energia, sourceAccountId: o.accounts.nubank });
    const planned = (await listEntries(o.ctx, { tab: "planned" })).find((e) => e.date === "2026-11-15")!;
    await confirmPlanned(o.at("2026-11-16"), { entryId: planned.id, date: "2026-11-16" });
    await generatePlanned(o.at("2026-11-16"));
    const november = (await listEntries(o.at("2026-11-16"), { cycleStart: "2026-11-10" })).filter((e) => e.description === "Energia");
    expect(november).toHaveLength(1);
  });
});

describe("importação", () => {
  it("linha de valor zero é ignorada (não aborta a importação)", async () => {
    const o = await owner(db);
    const ofx = `<OFX><STMTTRN><DTPOSTED>20261120<TRNAMT>0.00<FITID>Z0<MEMO>SALDO ANTERIOR</STMTTRN><STMTTRN><DTPOSTED>20261120<TRNAMT>-10.00<FITID>Z1<MEMO>PADARIA</STMTTRN></OFX>`;
    const s = await importStatement(o.ctx, { accountId: o.accounts.principal, format: "ofx" }, enc(ofx));
    expect(s.total).toBe(1);
  });

  it("linha já conciliada não pode ser resolvida de novo", async () => {
    const o = await owner(db);
    await createEntry(o.ctx, { type: "expense", date: "2026-11-19", description: "Mercado", categoryId: o.cat.mercado, amountCents: 4500, sourceId: o.accounts.nubank });
    await importStatement(o.ctx, { accountId: o.accounts.nubank, format: "nubank_conta_csv" }, enc("Data,Valor,Identificador,Descrição\n20/11/2026,-45.00,k1,MERCADO\n"));
    const [line] = await db.execute(sql`select id from import_line where owner_id = ${o.ctx.ownerId}`).then((r) => (r as unknown as { rows: Array<{ id: string }> }).rows);
    await expect(resolveReview(o.ctx, { action: "ignore", lineId: line!.id })).rejects.toThrow(/já foi revisada/);
    expect(await reviewQueue(o.ctx)).toHaveLength(0);
  });
});

describe("banco: ciclo fechado e vínculos entre donas", () => {
  it("mover um lançamento de um evento de ciclo fechado é barrado", async () => {
    const o = await owner(db, "2026-11-25");
    const [closedEntry] = await createEntry(o.ctx, { type: "expense", date: "2026-11-20", description: "A", categoryId: o.cat.mercado, amountCents: 100, sourceId: o.accounts.nubank });
    const later = o.at("2026-12-20");
    const [openEntry] = await createEntry(later, { type: "expense", date: "2026-12-15", description: "B", categoryId: o.cat.mercado, amountCents: 100, sourceId: o.accounts.nubank });
    const [c] = await db.select().from(cycle).where(and(eq(cycle.ownerId, o.ctx.ownerId), eq(cycle.startDate, "2026-11-10")));
    await closeCycle(later, { cycleId: c!.id });
    const [p] = await db.select().from(posting).where(eq(posting.entryId, closedEntry!));
    await expect(db.update(posting).set({ entryId: openEntry! }).where(eq(posting.id, p!.id))).rejects.toThrow();
    await reopenCycle(later, { cycleId: c!.id, reason: "teste" });
  });

  it("estorno não pode apontar para compra de outra dona", async () => {
    const a = await owner(db);
    const b = await owner(db);
    const [bEntry] = await createEntry(b.ctx, { type: "expense", date: "2026-11-20", description: "B", categoryId: b.cat.mercado, amountCents: 100, sourceId: b.accounts.nubank });
    const [aEntry] = await createEntry(a.ctx, { type: "expense", date: "2026-11-20", description: "A", categoryId: a.cat.mercado, amountCents: 100, sourceId: a.accounts.nubank });
    await expect(db.update(entry).set({ refundOfEntryId: bEntry! }).where(eq(entry.id, aEntry!))).rejects.toThrow();
  });
});

describe("isolamento por dona nos módulos secundários (lacuna do crítico)", () => {
  it("nenhuma ação de uma dona alcança dados de outra", async () => {
    const a = await owner(db);
    const b = await owner(db);
    const [bInvoiceEntry] = await createEntry(b.ctx, { type: "expense", date: "2026-11-20", description: "x", categoryId: b.cat.casa, amountCents: 100, sourceId: b.accounts.cardB });
    const [bInv] = await db.select({ id: posting.invoiceId }).from(posting).where(and(eq(posting.entryId, bInvoiceEntry!), sql`${posting.invoiceId} is not null`));
    const envId = await createEnvelope(b.ctx, { name: "E", accountId: b.accounts.nubank, categoryIds: [b.cat.mercado], amountCents: 1000, startedOn: "2026-11-10" });
    const recId = await createRecurrence(b.ctx, { description: "R", type: "expense", amountMode: "fixed", amountCents: 100, frequency: "monthly", day: 5, startsOn: "2026-11-01", categoryId: b.cat.casa, sourceAccountId: b.accounts.nubank });
    const rule = await createRule(b.ctx, { pattern: "padaria", categoryId: b.cat.mercado });
    await addHoliday(b.ctx, { date: "2026-12-08", name: "Local" });
    const [hol] = await db.select().from(holiday).where(eq(holiday.ownerId, b.ctx.ownerId));
    const [bPerson] = await db.select().from(person).where(and(eq(person.ownerId, b.ctx.ownerId), eq(person.role, "partner")));
    await createEntry(b.ctx, { type: "expense", date: "2026-11-12", description: "Água", categoryId: b.cat.agua, amountCents: 1000, sourceId: b.accounts.nubank, split: { myPercent: 50, settleMode: "item" } });
    const bItems = (await partnerView(b.ctx)).pendingItems.map((i) => i.id);
    const [bCycle] = await db.select().from(cycle).where(eq(cycle.ownerId, b.ctx.ownerId));

    const attempts: Array<[string, () => Promise<unknown>]> = [
      ["updateCardRules", () => updateCardRules(a.ctx, { cardId: b.accounts.cardB, paymentAccountId: a.accounts.principal, dueDay: 1, closingOffset: 1, closingOffsetUnit: "calendar_days", dueAdjustment: "none", plannedPaymentRule: "on_due", plannedPaymentDay: null, closingDayGoesToNext: true, creditLimitCents: null })],
      ["addSnapshot", () => addSnapshot(a.ctx, { accountId: b.accounts.reserva, date: "2026-11-25", balanceCents: 1 })],
      ["renameOrArchiveAccount", () => renameOrArchiveAccount(a.ctx, { accountId: b.accounts.nubank, archived: true })],
      ["updateInvoice", () => updateInvoice(a.ctx, { invoiceId: bInv!.id!, dueDate: "2026-12-01" })],
      ["listInvoices", () => listInvoices(a.ctx, b.accounts.cardB)],
      ["setEnvelopeAmount", () => setEnvelopeAmount(a.ctx, { envelopeId: envId, amountCents: 1, fromCycleStart: "2026-12-10" })],
      ["endRecurrence", () => endRecurrence(a.ctx, { recurrenceId: recId })],
      ["closeCycle", () => closeCycle(a.ctx, { cycleId: bCycle!.id })],
      ["updateCategory", () => updateCategory(a.ctx, { categoryId: b.cat.mercado, name: "Hack" })],
      ["settlePartner", () => settlePartner(a.ctx, { date: "2026-11-20", accountId: a.accounts.nubank, postingIds: bItems })],
    ];
    for (const [name, fn] of attempts) await expect(fn(), name).rejects.toThrow();
    // ações "silenciosas" (filtradas por dona) não podem ter efeito
    await setRuleActive(a.ctx, { ruleId: rule.id, active: false });
    await deleteRule(a.ctx, rule.id);
    await removeHoliday(a.ctx, hol!.id);
    await renamePerson(a.ctx, { personId: bPerson!.id, name: "Hack" });
    const [ruleAfter] = await db.select().from(categorizationRule).where(eq(categorizationRule.id, rule.id));
    expect(ruleAfter?.active).toBe(true);
    expect(await db.select().from(holiday).where(eq(holiday.id, hol!.id))).toHaveLength(1);
    const [personAfter] = await db.select().from(person).where(eq(person.id, bPerson!.id));
    expect(personAfter!.name).not.toBe("Hack");
    expect((await partnerView(b.ctx)).pendingItems).toHaveLength(1);
  });
});
