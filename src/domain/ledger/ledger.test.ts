import { describe, expect, it } from "vitest";
import {
  assertBalanced,
  cardPayment,
  entryAmount,
  income,
  LedgerError,
  purchase,
  purchasePaidByOther,
  refund,
  settlement,
  surplusRelease,
  thirdPartyIn,
  thirdPartyOut,
  transfer,
} from "./entries";
import { cardInstallments, installmentAmounts, otherPersonInstallments } from "./installments";
import { makeCalendar } from "../dates/calendar";

const sum = (ps: { amountCents: number }[]) => ps.reduce((a, p) => a + p.amountCents, 0);
const amountOf = (ps: { accountId: string; amountCents: number }[], id: string) =>
  ps.filter((p) => p.accountId === id).reduce((a, p) => a + p.amountCents, 0);

describe("partidas dobradas (RN-01)", () => {
  it("recusa evento que não fecha", () => {
    expect(() => assertBalanced([{ accountId: "a", amountCents: 1 }, { accountId: "b", amountCents: -2 }])).toThrow(LedgerError);
    expect(() => assertBalanced([{ accountId: "a", amountCents: 0 }, { accountId: "b", amountCents: 0 }])).toThrow(LedgerError);
  });
  it("salário: conta + / receita −", () => {
    const e = income({ accountId: "principal", categoryId: "salario", amountCents: 500000 });
    expect(e.postings).toEqual([
      { accountId: "principal", amountCents: 500000 },
      { accountId: "salario", amountCents: -500000 },
    ]);
  });
  it("transferência e pagamento de fatura não tocam categorias (RN-01.2, RN-06)", () => {
    const t = transfer({ fromAccountId: "principal", toAccountId: "nubank", amountCents: 50000 });
    expect(t.kind).toBe("transfer");
    expect(sum(t.postings)).toBe(0);
    const p = cardPayment({ fromAccountId: "principal", cardAccountId: "cartao", invoiceId: "inv", amountCents: 98000 });
    expect(p.postings[0]).toEqual({ accountId: "cartao", amountCents: 98000, invoiceId: "inv" });
    expect(() => transfer({ fromAccountId: "x", toAccountId: "x", amountCents: 1 })).toThrow(LedgerError);
  });
  it("despesa dividida registra só a sua parte; centavo extra é seu", () => {
    const e = purchase({
      categoryId: "agua",
      from: { accountId: "nubank" },
      totalCents: 9001,
      split: { personAccountId: "parceiro", myPercent: 50, settleMode: "item" },
    });
    expect(amountOf(e.postings, "agua")).toBe(4501);
    expect(amountOf(e.postings, "parceiro")).toBe(4500);
    expect(amountOf(e.postings, "nubank")).toBe(-9001);
  });
  it("aluguel pago pelo parceiro: despesa da sua metade e dívida com ele", () => {
    const e = purchasePaidByOther({ categoryId: "aluguel", totalCents: 120000, split: { personAccountId: "parceiro", myPercent: 50, settleMode: "item" } });
    expect(e.postings).toEqual([
      { accountId: "aluguel", amountCents: 60000 },
      { accountId: "parceiro", amountCents: -60000, settleMode: "item" },
    ]);
  });
  it("acerto: Parceiro devolve / você paga", () => {
    expect(settlement({ personAccountId: "parceiro", accountId: "nubank", amountCents: 4500, direction: "receive" }).postings).toEqual([
      { accountId: "nubank", amountCents: 4500 },
      { accountId: "parceiro", amountCents: -4500 },
    ]);
    expect(amountOf(settlement({ personAccountId: "parceiro", accountId: "principal", amountCents: 60000, direction: "pay" }).postings, "parceiro")).toBe(60000);
  });
});

describe("caixa do familiar (RN-09, T5)", () => {
  it("entrada: seu convênio é receita, o resto vai para o caixa; pagamento sai do caixa", () => {
    const entrada = thirdPartyIn({ accountId: "nubank", totalCents: 170000, myIncomeCents: 40000, incomeCategoryId: "ajuda", thirdPartyAccountId: "familiar" });
    expect(amountOf(entrada.postings, "ajuda")).toBe(-40000);
    expect(amountOf(entrada.postings, "familiar")).toBe(-130000);
    const pago = thirdPartyOut({ thirdPartyAccountId: "familiar", fromAccountId: "nubank", amountCents: 125000 });
    const caixa = -(amountOf(entrada.postings, "familiar") + amountOf(pago.postings, "familiar"));
    expect(caixa).toBe(5000);
    const sobra = surplusRelease({ thirdPartyAccountId: "familiar", incomeCategoryId: "ajuda", amountCents: caixa });
    expect(amountOf(sobra.postings, "ajuda")).toBe(-5000);
  });
});

describe("estorno (RN-08, T7)", () => {
  const original = purchase({
    categoryId: "casa",
    from: { accountId: "cartao", invoiceId: "i1" },
    totalCents: 10000,
    split: { personAccountId: "parceiro", myPercent: 50, settleMode: "cycle" },
  }).postings;
  it("reduz despesa e acerto proporcionalmente", () => {
    const e = refund({ original, sourceAccountId: "cartao", amountCents: 10000, alreadyRefundedCents: 0, to: { accountId: "cartao", invoiceId: "i3" } });
    expect(e.kind).toBe("refund");
    expect(amountOf(e.postings, "casa")).toBe(-5000);
    expect(amountOf(e.postings, "parceiro")).toBe(-5000);
    expect(amountOf(e.postings, "cartao")).toBe(10000);
  });
  it("estorno parcial limitado ao valor da compra", () => {
    expect(() => refund({ original, sourceAccountId: "cartao", amountCents: 6000, alreadyRefundedCents: 5000, to: { accountId: "cartao" } })).toThrow(LedgerError);
    const e = refund({ original, sourceAccountId: "cartao", amountCents: 3001, alreadyRefundedCents: 0, to: { accountId: "cartao" } });
    expect(sum(e.postings)).toBe(0);
    expect(entryAmount(e.postings)).toBe(3001);
  });
});

describe("parcelas (T6)", () => {
  const cal = makeCalendar();
  it("centavo que sobra fica na 1ª parcela", () => {
    expect(installmentAmounts(100001, 10)).toEqual([10001, ...Array(9).fill(10000)]);
    expect(() => installmentAmounts(100, 0)).toThrow(LedgerError);
  });
  it("cada parcela no cartão cai numa fatura seguinte", () => {
    const rules = { dueDay: 15, closingOffset: 7, closingOffsetUnit: "business_days", dueAdjustment: "next", plannedPaymentRule: "on_payday" } as const;
    const parts = cardInstallments(rules, "2026-11-20", 100000, 10, cal);
    expect(parts.map((p) => p.invoice?.dueDate.slice(0, 7))).toEqual([
      "2026-12", "2027-01", "2027-02", "2027-03", "2027-04", "2027-05", "2027-06", "2027-07", "2027-08", "2027-09",
    ]);
    expect(parts[2]!.date).toBe("2027-01-20");
  });
  it("T6: 10× R$ 100 no cartão do parceiro → por parcela R$ 50 de despesa e R$ 50 devidos", () => {
    const parts = otherPersonInstallments("2026-11-15", 100000, 10);
    expect(parts).toHaveLength(10);
    expect(parts[9]!.date).toBe("2027-08-15");
    const e = purchasePaidByOther({ categoryId: "casa", totalCents: parts[0]!.amountCents, split: { personAccountId: "parceiro", myPercent: 50, settleMode: "cycle" } });
    expect(amountOf(e.postings, "casa")).toBe(5000);
    expect(amountOf(e.postings, "parceiro")).toBe(-5000);
  });
});
