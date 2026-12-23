import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@/infra/db/client";
import { entry, importLine, invoice, posting } from "@/infra/db/schema";
import { owner } from "@/test/fixtures";
import { testDb } from "@/test/harness";
import { addSnapshot, listAccounts } from "./accounts";
import { closeCycle, reopenCycle } from "./cycles";
import { confirmPlanned, createEntry, deleteEntry, editEntry } from "./entries";
import { createEnvelope } from "./envelopes";
import { importStatement, resolveInput, resolveReview, reviewQueue } from "./imports";
import { relativeSummary, partnerView, releaseSurplusNow, runSurplusRelease, settlePartner } from "./people";
import { reservaData, entryDetail, homeData, listEntries, projectionData, spendingByCategory } from "./queries";
import { createRecurrence, endRecurrence, generatePlanned } from "./recurrences";
import { exportData } from "./export";
import { UseCaseError } from "./ctx";

/**
 * Testes de integração do núcleo financeiro: casos de uso reais contra Postgres (PGlite)
 * com as migrações e os triggers de garantia. Cenários T1–T10 de docs/regras-de-negocio.md.
 */
let db: Db;
beforeAll(async () => {
  db = await testDb();
});

const enc = (s: string) => new TextEncoder().encode(s);
const ofx = (rows: Array<[string, string, string, string]>) =>
  enc(`OFXHEADER:100\n<OFX><BANKTRANLIST>${rows.map(([d, v, id, m]) => `<STMTTRN><DTPOSTED>${d}<TRNAMT>${v}<FITID>${id}<MEMO>${m}</STMTTRN>`).join("\n")}</BANKTRANLIST></OFX>`);

async function invoiceOf(entryId: string) {
  const [p] = await db.select({ inv: invoice }).from(posting).innerJoin(invoice, eq(invoice.id, posting.invoiceId)).where(eq(posting.entryId, entryId));
  return p!.inv;
}

describe("garantias do banco", () => {
  it("evento que não fecha é recusado pelo Postgres no commit", async () => {
    const o = await owner(db);
    const [e] = await db.select().from(entry).where(eq(entry.ownerId, o.ctx.ownerId)).limit(1);
    await expect(db.transaction(async (tx) => tx.insert(posting).values({ ownerId: o.ctx.ownerId, entryId: e!.id, ledgerAccountId: o.accounts.nubank, amountCents: 1 }))).rejects.toThrow();
  });

  it("lançamento em cartão sem fatura é recusado", async () => {
    const o = await owner(db);
    const [e] = await db.select().from(entry).where(eq(entry.ownerId, o.ctx.ownerId)).limit(1);
    await expect(
      db.transaction(async (tx) => {
        await tx.insert(posting).values({ ownerId: o.ctx.ownerId, entryId: e!.id, ledgerAccountId: o.accounts.cardB, amountCents: 100 });
        await tx.insert(posting).values({ ownerId: o.ctx.ownerId, entryId: e!.id, ledgerAccountId: o.accounts.nubank, amountCents: -100 });
      }),
    ).rejects.toSatisfy((e: unknown) => /fatura/.test(String((e as { cause?: Error }).cause?.message ?? e)));
  });

  it("isolamento: uma dona não usa conta de outra", async () => {
    const a = await owner(db);
    const b = await owner(db);
    await expect(createEntry(a.ctx, { type: "expense", date: "2026-11-20", description: "isolamento-teste", categoryId: a.cat.mercado, amountCents: 100, sourceId: b.accounts.nubank })).rejects.toBeInstanceOf(UseCaseError);
    await expect(createEntry(a.ctx, { type: "expense", date: "2026-11-20", description: "isolamento-teste", categoryId: b.cat.mercado, amountCents: 100, sourceId: a.accounts.nubank })).rejects.toBeInstanceOf(UseCaseError);
    expect(await listEntries(a.ctx, { q: "isolamento-teste" })).toHaveLength(0);
    expect(await listEntries(b.ctx, { q: "isolamento-teste" })).toHaveLength(0);
  });

  it("ciclo fechado: só categoria e descrição mudam; reabrir fica na auditoria (RN-03, RN-15)", async () => {
    const o = await owner(db, "2026-11-25");
    const [id] = await createEntry(o.ctx, { type: "expense", date: "2026-11-20", description: "Mercado", categoryId: o.cat.mercado, amountCents: 4500, sourceId: o.accounts.nubank });
    const later = o.at("2026-12-20");
    const [cyc] = await db.execute(sql`select id from cycle where owner_id = ${o.ctx.ownerId} and start_date = '2026-11-10'`).then((r) => (r as unknown as { rows: Array<{ id: string }> }).rows);
    await closeCycle(later, { cycleId: cyc!.id });
    await expect(editEntry(later, { entryId: id!, amountCents: 5000 })).rejects.toThrow(/fechado/i);
    await expect(deleteEntry(later, { entryId: id! })).rejects.toThrow(/fechado/i);
    await expect(createEntry(later, { type: "expense", date: "2026-11-21", description: "x", categoryId: o.cat.mercado, amountCents: 1, sourceId: o.accounts.nubank })).rejects.toThrow(/fechado/i);
    // direto no banco também é barrado
    await expect(db.update(posting).set({ amountCents: 1 }).where(eq(posting.entryId, id!))).rejects.toThrow();
    await editEntry(later, { entryId: id!, description: "Mercado do bairro", categoryId: o.cat.racao });
    const d = await entryDetail(later, id!);
    expect(d!.entry.description).toBe("Mercado do bairro");
    expect(d!.postings.some((p) => p.account.id === o.cat.racao)).toBe(true);
    await expect(reopenCycle(later, { cycleId: cyc!.id, reason: "" })).rejects.toThrow();
    await reopenCycle(later, { cycleId: cyc!.id, reason: "corrigir valor" });
    await editEntry(later, { entryId: id!, amountCents: 5000 });
  });
});

describe("cartões e faturas (T1, T2)", () => {
  it("T1: compra de R$ 300 em 20/11 → fatura de 15/12, caixa em 10/12, comprometido no próximo ciclo", async () => {
    const o = await owner(db);
    const [id] = await createEntry(o.ctx, { type: "expense", date: "2026-11-20", description: "Loja", categoryId: o.cat.casa, amountCents: 30000, sourceId: o.accounts.cardB });
    const inv = await invoiceOf(id!);
    expect(inv.dueDate).toBe("2026-12-15");
    expect(inv.plannedPaymentDate).toBe("2026-12-10");
    expect((await entryDetail(o.ctx, id!))!.cashDate).toBe("2026-12-10");
    const home = await homeData(o.ctx);
    expect(home.ahead.nextCycleCents).toBe(30000);
    // competência no ciclo de novembro
    const report = await spendingByCategory(o.ctx, { from: "2026-11-10", to: "2026-11-10", by: "cycle" });
    expect(report.total).toBe(30000);
  });

  it("T2: compra em 04/12 cai na fatura de 15/01 com caixa em 08/01", async () => {
    const o = await owner(db);
    const [id] = await createEntry(o.ctx, { type: "expense", date: "2026-12-04", description: "Loja", categoryId: o.cat.casa, amountCents: 10000, sourceId: o.accounts.cardB });
    const inv = await invoiceOf(id!);
    expect([inv.dueDate, inv.plannedPaymentDate]).toEqual(["2027-01-15", "2027-01-08"]);
  });

  it("fechamento real registrado realoca a compra (a fatura importada prevalece)", async () => {
    const o = await owner(db);
    const [id] = await createEntry(o.ctx, { type: "expense", date: "2026-12-03", description: "Loja", categoryId: o.cat.casa, amountCents: 10000, sourceId: o.accounts.cardB });
    const inv = await invoiceOf(id!);
    expect(inv.dueDate).toBe("2026-12-15");
    const { updateInvoice } = await import("./invoices");
    await updateInvoice(o.ctx, { invoiceId: inv.id, closingDateActual: "2026-12-02" });
    expect((await invoiceOf(id!)).dueDate).toBe("2027-01-15");
  });
});

describe("importação (T3, T4, T8, T10)", () => {
  it("T3: transferência Banco Principal → Nubank importada dos dois lados vira uma única transferência", async () => {
    const o = await owner(db);
    await importStatement(o.ctx, { accountId: o.accounts.principal, format: "ofx" }, ofx([["20261111", "-500.00", "B1", "PIX ENVIADO NUBANK"]]));
    const s = await importStatement(o.ctx, { accountId: o.accounts.nubank, format: "nubank_conta_csv" }, enc("Data,Valor,Identificador,Descrição\n11/11/2026,500.00,n1,Transferência recebida\n"));
    expect(s.matched).toBe(1);
    const all = await listEntries(o.ctx, { cycleStart: "2026-11-10" });
    const imported = all.filter((e) => e.source === "import");
    expect(imported.map((e) => e.kind)).toEqual(["transfer"]);
    expect(await reviewQueue(o.ctx)).toHaveLength(0);
    const report = await spendingByCategory(o.ctx, { from: "2026-11-10", to: "2026-11-10", by: "cycle" });
    expect(report.total).toBe(0);
  });

  it("T4: Pix de pagamento da fatura do Banco Principal vira pagamento de fatura, não despesa", async () => {
    const o = await owner(db);
    await createEntry(o.ctx, { type: "expense", date: "2026-11-20", description: "Loja", categoryId: o.cat.casa, amountCents: 98000, sourceId: o.accounts.cardB });
    const s = await importStatement(o.at("2026-12-10"), { accountId: o.accounts.principal, format: "ofx" }, ofx([["20261210", "-980.00", "B9", "PIX PAGAMENTO FATURA CARTAO"]]));
    expect(s.matched).toBe(1);
    const list = await listEntries(o.at("2026-12-10"), { cycleStart: "2026-12-10" });
    expect(list.find((e) => e.source === "import")?.kind).toBe("card_payment");
    const accounts = await listAccounts(o.at("2026-12-10"));
    expect(accounts.find((a) => a.id === o.accounts.cardB)!.balanceCents).toBe(0);
    expect(accounts.find((a) => a.id === o.accounts.principal)!.balanceCents).toBe(300000 - 98000);
  });

  it("T10: lançamento manual de R$ 45 + importação da mesma compra → uma movimentação, categoria mantida", async () => {
    const o = await owner(db);
    const [id] = await createEntry(o.ctx, { type: "expense", date: "2026-11-19", description: "Mercado", categoryId: o.cat.mercado, amountCents: 4500, sourceId: o.accounts.nubank });
    const s = await importStatement(o.ctx, { accountId: o.accounts.nubank, format: "nubank_conta_csv" }, enc("Data,Valor,Identificador,Descrição\n20/11/2026,-45.00,x1,COMPRA MERCADO DIA\n"));
    expect(s).toMatchObject({ matched: 1, created: 0, review: 0 });
    const d = await entryDetail(o.ctx, id!);
    expect(d!.entry.date).toBe("2026-11-20"); // data do banco prevalece
    expect(d!.postings.find((p) => p.account.id === o.cat.mercado)?.amountCents).toBe(4500);
    // reimportar o mesmo arquivo é recusado; linha repetida em outro arquivo é ignorada
    await expect(importStatement(o.ctx, { accountId: o.accounts.nubank, format: "nubank_conta_csv" }, enc("Data,Valor,Identificador,Descrição\n20/11/2026,-45.00,x1,COMPRA MERCADO DIA\n"))).rejects.toThrow(/já foi importado/);
    const again = await importStatement(o.ctx, { accountId: o.accounts.nubank, format: "nubank_conta_csv" }, enc("Data,Valor,Identificador,Descrição\n20/11/2026,-45.00,x1,COMPRA MERCADO DIA\n21/11/2026,-10.00,x2,PADARIA\n"));
    expect(again.duplicates).toBe(1);
    // excluir o lançamento conciliado devolve a linha para a revisão
    await deleteEntry(o.ctx, { entryId: id! });
    const queue = await reviewQueue(o.ctx);
    expect(queue.some((l) => l.rawDescription === "COMPRA MERCADO DIA")).toBe(true);
  });

  it("T8: energia prevista ~R$ 145, real R$ 190 → revisão; ao vincular, o real substitui o previsto", async () => {
    const o = await owner(db, "2026-11-12");
    await createRecurrence(o.ctx, { description: "Energia", type: "expense", amountMode: "variable", amountCents: 14500, frequency: "monthly", day: 15, startsOn: "2026-11-01", categoryId: o.cat.energia, sourceAccountId: o.accounts.nubank, split: { myPercent: 50, settleMode: "item" } });
    const planned = (await listEntries(o.ctx, { tab: "planned", cycleStart: "2026-11-10" })).find((e) => e.description === "Energia" && e.date === "2026-11-15")!;
    const s = await importStatement(o.at("2026-11-16"), { accountId: o.accounts.nubank, format: "nubank_conta_csv" }, enc("Data,Valor,Identificador,Descrição\n16/11/2026,-190.00,e1,ENEL ENERGIA\n"));
    expect(s.review).toBe(1);
    const [line] = await reviewQueue(o.ctx);
    expect(line!.matchReason).toMatch(/20%/);
    await resolveReview(o.ctx, resolveInput.parse({ action: "link", lineId: line!.id, entryId: planned.id }));
    const d = await entryDetail(o.ctx, planned.id);
    expect(d!.entry.status).toBe("confirmed");
    expect(d!.postings.find((p) => p.account.id === o.cat.energia)?.amountCents).toBe(9500);
    // e a recorrência variável passa a prever a média dos reais
    await generatePlanned(o.at("2026-11-16"));
    const next = (await listEntries(o.at("2026-11-16"), { tab: "planned", cycleStart: "2026-12-10" })).find((e) => e.description === "Energia" && e.date === "2026-12-15");
    expect(next?.amountCents).toBe(19000);
  });

  it("linha sem regra vai para a revisão; ao categorizar com regra, a próxima importação usa a regra", async () => {
    const o = await owner(db);
    await importStatement(o.ctx, { accountId: o.accounts.nubank, format: "nubank_conta_csv" }, enc("Data,Valor,Identificador,Descrição\n18/11/2026,-30.00,p1,PADARIA PAO QUENTE\n"));
    const [line] = await reviewQueue(o.ctx);
    await resolveReview(o.ctx, { action: "categorize", lineId: line!.id, categoryId: o.cat.mercado, createRule: true });
    const s = await importStatement(o.ctx, { accountId: o.accounts.nubank, format: "nubank_conta_csv" }, enc("Data,Valor,Identificador,Descrição\n22/11/2026,-12.00,p2,PADARIA PAO QUENTE\n"));
    expect(s).toMatchObject({ created: 1, review: 0 });
  });
});

describe("familiar (T5, T5b)", () => {
  it("T5: entrada de R$ 1.700, pagamento de R$ 1.250,00 → R$ 400,00 de receita na entrada e R$ 50,00 de sobra no fim do dia", async () => {
    const o = await owner(db, "2026-12-08");
    await createEntry(o.ctx, { type: "relative_in", date: "2026-12-08", amountCents: 170000, accountId: o.accounts.nubank });
    await createEntry(o.ctx, { type: "relative_out", date: "2026-12-08", description: "Boleto do familiar", amountCents: 125000, accountId: o.accounts.nubank });
    expect((await relativeSummary(o.ctx)).balanceCents).toBe(5000);
    expect((await runSurplusRelease(o.ctx)).releasedCents).toBe(0); // ainda é o mesmo dia
    const next = o.at("2026-12-09");
    expect((await runSurplusRelease(next)).releasedCents).toBe(5000);
    expect((await runSurplusRelease(next)).releasedCents).toBe(0); // idempotente
    expect((await relativeSummary(next)).balanceCents).toBe(0);
    const income = await db.execute(sql`select coalesce(sum(p.amount_cents),0)::bigint as total from posting p join entry e on e.id = p.entry_id where p.ledger_account_id = ${o.cat.ajuda} and e.deleted_at is null`);
    expect(Number((income as unknown as { rows: Array<{ total: string }> }).rows[0]!.total)).toBe(-(40000 + 5000));
    // nenhuma despesa sua
    expect((await spendingByCategory(next, { from: "2026-11-10", to: "2026-11-10", by: "cycle" })).total).toBe(0);
  });

  it("botão liberar sobra agora", async () => {
    const o = await owner(db, "2026-12-08");
    await createEntry(o.ctx, { type: "relative_in", date: "2026-12-08", amountCents: 100000, accountId: o.accounts.nubank, myIncomeCents: 0 });
    expect((await releaseSurplusNow(o.ctx)).releasedCents).toBe(100000);
    await expect(releaseSurplusNow(o.ctx)).rejects.toThrow(/zerado/);
  });

  it("T5b: dia 10 sem transferência do familiar → seu convênio previsto desconta do Livre para gastar", async () => {
    const o = await owner(db, "2026-12-10");
    const before = (await homeData(o.ctx)).free.freeCents;
    await createRecurrence(o.ctx, { description: "Meu convênio", type: "expense", amountMode: "fixed", amountCents: 40000, frequency: "monthly", day: 10, startsOn: "2026-12-01", categoryId: o.cat.convenio, sourceAccountId: o.accounts.nubank });
    const home = await homeData(o.ctx);
    expect(before - home.free.freeCents).toBe(40000);
    expect(home.startCycle.some((i) => i.description === "Meu convênio")).toBe(true);
  });
});

describe("Parceiro (T6) e acertos", () => {
  it("T6: 10× R$ 100 no cartão do parceiro → R$ 50 de despesa e R$ 50 devidos por parcela; projeção até a 10ª", async () => {
    const o = await owner(db);
    const ids = await createEntry(o.ctx, { type: "expense_by_partner", date: "2026-11-15", description: "Cama pet", categoryId: o.cat.racao, amountCents: 100000, split: { myPercent: 50, settleMode: "cycle" }, installments: 10 });
    expect(ids).toHaveLength(10);
    const view = await partnerView(o.ctx);
    expect(view.cycleNetCents).toBe(-5000);
    expect(view.upcoming).toHaveLength(9);
    const proj = await projectionData(o.ctx);
    expect(proj.horizon >= "2027-08-15").toBe(true);
    // nenhuma conta sua foi afetada
    const acc = await listAccounts(o.ctx);
    expect(acc.find((a) => a.id === o.accounts.nubank)!.balanceCents).toBe(100000);
  });

  it("item a item: água paga por você, Parceiro devolve a metade", async () => {
    const o = await owner(db);
    await createEntry(o.ctx, { type: "expense", date: "2026-11-12", description: "Água", categoryId: o.cat.agua, amountCents: 9001, sourceId: o.accounts.nubank, split: { myPercent: 50, settleMode: "item" } });
    const v = await partnerView(o.ctx);
    expect(v.pendingItems.map((i) => i.amountCents)).toEqual([4500]);
    const r = await settlePartner(o.ctx, { date: "2026-11-20", accountId: o.accounts.nubank, postingIds: v.pendingItems.map((i) => i.id) });
    expect(r.netCents).toBe(4500);
    const after = await partnerView(o.ctx);
    expect(after.pendingItems).toHaveLength(0);
    expect(after.balanceCents).toBe(0);
    expect((await spendingByCategory(o.ctx, { from: "2026-11-10", to: "2026-11-10", by: "cycle" })).total).toBe(4501);
  });

  it("compensação do ciclo: valor líquido único", async () => {
    const o = await owner(db);
    await createEntry(o.ctx, { type: "expense", date: "2026-11-14", description: "Ração", categoryId: o.cat.racao, amountCents: 20000, sourceId: o.accounts.nubank, split: { myPercent: 50, settleMode: "cycle" } });
    await createEntry(o.ctx, { type: "expense_by_partner", date: "2026-11-15", description: "Areia", categoryId: o.cat.racao, amountCents: 6000, split: { myPercent: 50, settleMode: "cycle" } });
    const v = await partnerView(o.ctx);
    expect(v.cycleNetCents).toBe(10000 - 3000);
    const r = await settlePartner(o.ctx, { date: "2026-11-25", accountId: o.accounts.nubank, cycleStart: "2026-11-10" });
    expect(r.netCents).toBe(7000);
    expect((await partnerView(o.ctx)).cycleNetCents).toBe(0);
  });
});

describe("estornos (T7)", () => {
  it("T7: estorno total de um parcelado depois da 3ª parcela → parcelas 4 a 10 canceladas e crédito no ciclo do estorno", async () => {
    const o = await owner(db, "2026-09-15");
    const ids = await createEntry(o.ctx, { type: "expense", date: "2026-09-12", description: "Sofá", categoryId: o.cat.casa, amountCents: 100000, sourceId: o.accounts.cardB, installments: 10 });
    await confirmPlanned(o.at("2026-11-12"), { entryId: ids[1]! });
    await confirmPlanned(o.at("2026-11-12"), { entryId: ids[2]! });
    const now = o.at("2026-11-20");
    const [refund] = await createEntry(now, { type: "refund", date: "2026-11-20", amountCents: 30000, originalEntryId: ids[0]! });
    const parts = await db.select().from(entry).where(and(eq(entry.installmentPlanId, (await entryDetail(now, ids[0]!))!.entry.installmentPlanId!), isNull(entry.deletedAt)));
    expect(parts.filter((p) => p.status === "discarded").map((p) => p.installmentNumber).sort((a, b) => a! - b!)).toEqual([4, 5, 6, 7, 8, 9, 10]);
    const d = await entryDetail(now, refund!);
    expect(d!.cycle.startDate).toBe("2026-11-10");
    expect(d!.postings.find((p) => p.account.id === o.cat.casa)?.amountCents).toBe(-30000);
    await expect(createEntry(now, { type: "refund", date: "2026-11-21", amountCents: 1, originalEntryId: ids[0]! })).rejects.toThrow();
  });

  it("estorno parcial limitado ao valor da compra (também no banco)", async () => {
    const o = await owner(db);
    const [id] = await createEntry(o.ctx, { type: "expense", date: "2026-11-15", description: "Tênis", categoryId: o.cat.casa, amountCents: 20000, sourceId: o.accounts.nubank });
    await createEntry(o.ctx, { type: "refund", date: "2026-11-16", amountCents: 15000, originalEntryId: id! });
    await expect(createEntry(o.ctx, { type: "refund", date: "2026-11-17", amountCents: 6000, originalEntryId: id! })).rejects.toThrow(/passar do valor/);
  });
});

describe("previsão e Início", () => {
  it("T9: salário de 09/10 (dia 10 no sábado) entra no ciclo do dia 10 e fica fora do livre do ciclo que termina", async () => {
    const o = await owner(db, "2026-10-09");
    const [id] = await createEntry(o.ctx, { type: "income", date: "2026-10-09", description: "Salário", categoryId: o.cat.salario, amountCents: 500000, accountId: o.accounts.principal, isSalary: true });
    expect((await entryDetail(o.ctx, id!))!.cycle.startDate).toBe("2026-10-10");
    const home = await homeData(o.ctx);
    expect(home.free.parts.earlySalary).toBe(500000);
  });

  it("Livre para gastar = bancos − envelopes − caixa do familiar − compromissos (RN-11)", async () => {
    const o = await owner(db, "2026-11-25");
    await createEnvelope(o.ctx, { name: "Alimentação", accountId: o.accounts.nubank, categoryIds: [o.cat.mercado], amountCents: 50000, startedOn: "2026-11-10" });
    await createEntry(o.ctx, { type: "expense", date: "2026-11-20", description: "Mercado", categoryId: o.cat.mercado, amountCents: 12000, sourceId: o.accounts.nubank });
    await createEntry(o.ctx, { type: "expense", date: "2026-11-21", description: "Loja", categoryId: o.cat.casa, amountCents: 30000, sourceId: o.accounts.cardN });
    const home = await homeData(o.ctx);
    // bancos 3.000 + 1.000 − 120 = 3.880; envelope 500 − 120 = 380; fatura Nubank (vence 16/12) é do próximo ciclo
    expect(home.free.parts.bank).toBe(388000);
    expect(home.envelopes[0]!.remainingCents).toBe(38000);
    expect(home.free.freeCents).toBe(388000 - 38000);
    expect(home.ahead.nextCycleCents).toBe(30000);
  });

  it("recorrências: horizonte de 3 ciclos, alteração só no futuro, encerrar apaga os futuros", async () => {
    const o = await owner(db, "2026-11-25");
    const recId = await createRecurrence(o.ctx, { description: "Aluguel ao parceiro", type: "pay_partner", amountMode: "fixed", amountCents: 60000, frequency: "monthly", day: 10, businessDayRule: "none", startsOn: "2026-11-01", sourceAccountId: o.accounts.principal });
    const planned = (await listEntries(o.ctx, { tab: "planned" })).filter((e) => e.description === "Aluguel ao parceiro");
    // horizonte: ciclo atual + 3 (até 09/03/2027); a de 10/11 está no ciclo atual (em atraso)
    expect(planned.map((p) => p.date).sort()).toEqual(["2026-11-10", "2026-12-10", "2027-01-10", "2027-02-10"]);
    expect(planned.find((p) => p.date === "2026-11-10")?.overdue).toBe(true);
    expect((await generatePlanned(o.ctx)).created).toBe(0);
    await endRecurrence(o.ctx, { recurrenceId: recId, endsOn: "2026-12-31" });
    expect((await listEntries(o.ctx, { tab: "planned" })).filter((e) => e.description === "Aluguel ao parceiro").map((e) => e.date).sort()).toEqual(["2026-11-10", "2026-12-10"]);
  });

  it("Reserva: saldo real informado gera rendimento (RN-14)", async () => {
    const o = await owner(db);
    await createEntry(o.ctx, { type: "transfer", date: "2026-11-15", amountCents: 20000, fromId: o.accounts.nubank, toId: o.accounts.reserva });
    const r = await addSnapshot(o.ctx, { accountId: o.accounts.reserva, date: "2026-11-25", balanceCents: 1023120 });
    expect(r.yieldCents).toBe(3120);
    const [c] = await reservaData(o.ctx);
    expect(c).toMatchObject({ balanceCents: 1023120, yieldCents: 3120 });
  });

  it("exportação não inclui segredos de autenticação", async () => {
    const o = await owner(db);
    const data = await exportData(o.ctx);
    const text = JSON.stringify(data);
    expect(data.data.accounts.length).toBeGreaterThan(10);
    expect(text).not.toMatch(/backupCodes|password|"secret"/);
  });
});
