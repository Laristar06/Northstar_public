import { describe, expect, it } from "vitest";
import { addDays, addMonths, DateError, diffDays, today, weekday } from "./dates";
import {
  bankHolidaySuggestions,
  easter,
  isBusinessDay,
  makeCalendar,
  nationalHolidays,
  nextBusinessDay,
  previousBusinessDay,
  subtractBusinessDays,
} from "./calendar";
import { cycleFromKey, cycleKey, cycleOf, cyclesBetween, nextCycle, paydayInMonth, salaryCycle } from "./cycles";
import { invoiceDates, invoiceForPurchase, type CardRules } from "../cards/invoices";

const cal = makeCalendar();

describe("datas", () => {
  it("rejeita datas inválidas", () => {
    expect(() => addDays("2026-02-30", 1)).toThrow(DateError);
    expect(() => addDays("26-1-1", 1)).toThrow(DateError);
  });
  it("aritmética sem fuso", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(diffDays("2026-11-20", "2026-12-10")).toBe(20);
    expect(weekday("2026-11-25")).toBe(3);
  });
  it("hoje no fuso de São Paulo", () => {
    // 02:00 UTC de 26/11 ainda é 25/11 em São Paulo (UTC−3)
    expect(today(new Date("2026-11-26T02:00:00Z"))).toBe("2026-11-25");
  });
});

describe("calendário (RN-04)", () => {
  it("Páscoa e feriados móveis", () => {
    expect(easter(2026)).toBe("2026-04-05");
    expect(easter(2027)).toBe("2027-03-28");
    expect(nationalHolidays(2026).map((h) => h.date)).toContain("2026-04-03");
    expect(bankHolidaySuggestions(2026).map((h) => h.date)).toEqual(["2026-02-16", "2026-02-17", "2026-06-04"]);
  });
  it("dia útil considera fim de semana, nacionais e extras", () => {
    expect(isBusinessDay("2026-11-20", cal)).toBe(false); // Consciência Negra
    expect(isBusinessDay("2026-11-21", cal)).toBe(false); // sábado
    expect(isBusinessDay("2026-12-08", makeCalendar(["2026-12-08"]))).toBe(false);
    expect(previousBusinessDay("2026-11-22", cal)).toBe("2026-11-19");
    expect(nextBusinessDay("2026-11-20", cal)).toBe("2026-11-23");
    expect(subtractBusinessDays("2026-12-15", 7, cal)).toBe("2026-12-04");
  });
});

describe("ciclos (RN-03)", () => {
  it("vai do dia 10 ao dia 9", () => {
    expect(cycleOf("2026-11-25")).toEqual({ start: "2026-11-10", end: "2026-12-09" });
    expect(cycleOf("2026-12-09")).toEqual({ start: "2026-11-10", end: "2026-12-09" });
    expect(cycleOf("2027-01-05")).toEqual({ start: "2026-12-10", end: "2027-01-09" });
    expect(cycleKey(cycleOf("2026-11-25"))).toBe("2026-11");
    expect(cycleFromKey("2026-12")).toEqual(nextCycle(cycleOf("2026-11-10")));
    expect(cyclesBetween(cycleFromKey("2026-11"), cycleFromKey("2027-01"))).toHaveLength(3);
  });
  it("T9: dia 10 no sábado → salário na sexta 09, competência no ciclo do dia 10", () => {
    // Outubro/2026: dia 10 é sábado.
    expect(weekday("2026-10-10")).toBe(6);
    expect(paydayInMonth(2026, 10, cal)).toBe("2026-10-09");
    expect(salaryCycle("2026-10-09", cal)).toEqual({ start: "2026-10-10", end: "2026-11-09" });
    // Um gasto comum no dia 09 continua no ciclo anterior.
    expect(cycleOf("2026-10-09").start).toBe("2026-09-10");
  });
});

const principal: CardRules = {
  dueDay: 15,
  closingOffset: 7,
  closingOffsetUnit: "business_days",
  dueAdjustment: "next",
  plannedPaymentRule: "on_payday",
};

describe("faturas (RN-05)", () => {
  it("datas da fatura de dez/26 do Banco Principal", () => {
    expect(invoiceDates(principal, "2026-12-01", cal)).toEqual({
      referenceMonth: "2026-12-01",
      dueDate: "2026-12-15",
      closingDate: "2026-12-04",
      plannedPaymentDate: "2026-12-10",
    });
  });
  it("T1: compra em 20/11 cai na fatura de 15/12 com caixa em 10/12", () => {
    const inv = invoiceForPurchase(principal, "2026-11-20", cal);
    expect(inv.dueDate).toBe("2026-12-15");
    expect(inv.plannedPaymentDate).toBe("2026-12-10");
  });
  it("T2: compra em 04/12 (dia do fechamento) cai na fatura de 15/01, caixa em 08/01", () => {
    const inv = invoiceForPurchase(principal, "2026-12-04", cal);
    expect(inv.dueDate).toBe("2027-01-15");
    // 10/01/2027 é domingo → salário na sexta 08/01.
    expect(inv.plannedPaymentDate).toBe("2027-01-08");
  });
  it("vencimento em dia não útil vai para o seguinte; pagamento no vencimento", () => {
    const nubank: CardRules = { ...principal, dueDay: 7, closingOffset: 7, closingOffsetUnit: "calendar_days", plannedPaymentRule: "on_due" };
    // 07/11/2026 é sábado → 09/11
    const inv = invoiceDates(nubank, "2026-11-01", cal);
    expect(inv.dueDate).toBe("2026-11-09");
    expect(inv.closingDate).toBe("2026-11-02");
    expect(inv.plannedPaymentDate).toBe("2026-11-09");
  });
  it("compra no dia do fechamento fica na fatura quando configurado", () => {
    const inv = invoiceForPurchase({ ...principal, closingDayGoesToNext: false }, "2026-12-04", cal);
    expect(inv.dueDate).toBe("2026-12-15");
  });
});
