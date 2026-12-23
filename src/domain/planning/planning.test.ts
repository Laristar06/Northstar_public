import { describe, expect, it } from "vitest";
import { makeCalendar } from "../dates/calendar";
import { expectedAmount, horizonEnd, needsReview, occurrences } from "./recurrence";
import { committedAhead, freeToSpend, project, type CashMovement } from "./forecast";
import { amountForCycle, envelopeRemaining } from "./envelopes";
import { reservaYield, essentialMonthlyCost, reserveStatus } from "./reserve";
import { personSummary, surplusReleasesDue } from "../people/people";

const cal = makeCalendar();

describe("recorrências (RN-07)", () => {
  it("salário mensal no dia 10 com ajuste para o dia útil anterior", () => {
    const dates = occurrences({ frequency: "monthly", day: 10, businessDayRule: "previous", startsOn: "2026-09-01" }, "2026-09-01", "2027-01-31", cal);
    expect(dates).toEqual(["2026-09-10", "2026-10-09", "2026-11-10", "2026-12-10", "2027-01-08"]);
  });
  it("semanal, com fim e limite", () => {
    const weekly = occurrences({ frequency: "weekly", weekday: 1, businessDayRule: "none", startsOn: "2026-11-01", maxOccurrences: 3 }, "2026-11-01", "2026-12-31", cal);
    expect(weekly).toEqual(["2026-11-02", "2026-11-09", "2026-11-16"]);
    const ended = occurrences({ frequency: "monthly", day: 5, businessDayRule: "none", startsOn: "2026-11-01", endsOn: "2026-12-31" }, "2026-11-01", "2027-03-31", cal);
    expect(ended).toEqual(["2026-11-05", "2026-12-05"]);
  });
  it("variável: média dos 3 últimos reais; sem histórico usa o informado", () => {
    expect(expectedAmount("variable", 14500, [])).toBe(14500);
    expect(expectedAmount("variable", 14500, [10000, 13000, 14000, 15000])).toBe(14000);
    expect(expectedAmount("fixed", 14500, [99999])).toBe(14500);
  });
  it("T8: previsto ~R$ 145 e real R$ 190 → diferença de 31% vai para a revisão", () => {
    expect(needsReview(14500, 19000)).toBe(true);
    expect(needsReview(14500, 16000)).toBe(false);
  });
  it("horizonte: mínimo de 3 ciclos ou o fim da última parcela", () => {
    expect(horizonEnd("2026-11-25", null)).toBe("2027-03-09");
    expect(horizonEnd("2026-11-25", "2027-08-15")).toBe("2027-09-09");
  });
});

describe("Livre para gastar (RN-11)", () => {
  const base = {
    today: "2026-11-25",
    bankBalancesCents: 300000,
    envelopeRemainingCents: [20000, -5000],
    thirdPartyCashCents: 0,
    plannedOutflows: [] as CashMovement[],
    earlySalaryCents: 0,
    owedToOthersCents: 0,
  };
  it("desconta envelopes (negativo não devolve), caixa do familiar e compromissos até o fim do ciclo", () => {
    const r = freeToSpend({
      ...base,
      thirdPartyCashCents: 5000,
      plannedOutflows: [
        { date: "2026-12-05", amountCents: -98000, label: "fatura", status: "planned" },
        { date: "2026-11-01", amountCents: -10000, label: "em atraso", status: "planned" },
        { date: "2026-12-10", amountCents: -60000, label: "próximo ciclo", status: "planned" },
        { date: "2026-12-01", amountCents: -500, label: "já pago", status: "confirmed" },
      ],
    });
    expect(r.cycle.end).toBe("2026-12-09");
    expect(r.parts).toMatchObject({ envelopes: 20000, thirdParty: 5000, commitments: 108000 });
    expect(r.freeCents).toBe(300000 - 20000 - 5000 - 108000);
  });
  it("T5b: convênio previsto sem a ajuda do familiar desconta do livre", () => {
    const r = freeToSpend({ ...base, today: "2026-12-10", envelopeRemainingCents: [], plannedOutflows: [{ date: "2026-12-10", amountCents: -40000, label: "convênio", status: "planned" }] });
    expect(r.freeCents).toBe(300000 - 40000);
  });
  it("salário antecipado fica fora do ciclo que termina", () => {
    const r = freeToSpend({ ...base, today: "2027-01-08", envelopeRemainingCents: [], bankBalancesCents: 800000, earlySalaryCents: 500000 });
    expect(r.freeCents).toBe(300000);
  });
  it("projeção por ciclo, atraso no ciclo atual e comprometido à frente", () => {
    const planned: CashMovement[] = [
      { date: "2026-11-20", amountCents: -1000, label: "atrasado", status: "planned" },
      { date: "2026-12-10", amountCents: 500000, label: "salário", status: "planned" },
      { date: "2026-12-10", amountCents: -98000, label: "fatura", status: "planned" },
      { date: "2027-02-10", amountCents: -60000, label: "aluguel", status: "planned" },
    ];
    const p = project("2026-11-25", 100000, planned, "2027-03-09");
    expect(p.map((c) => c.cycle.start)).toEqual(["2026-11-10", "2026-12-10", "2027-01-10", "2027-02-10"]);
    expect(p[0]!.endBalanceCents).toBe(99000);
    expect(p[1]!).toMatchObject({ inflowsCents: 500000, outflowsCents: 98000, endBalanceCents: 501000, estimate: false });
    expect(p[3]!.estimate).toBe(true);
    expect(committedAhead("2026-11-25", planned)).toEqual({ nextCycleCents: 98000, laterCents: 60000 });
  });
});

describe("envelopes (RN-12)", () => {
  it("a sobra acumula e o valor tem vigência", () => {
    const amounts = [
      { effectiveFrom: "2026-10-10", amountCents: 50000 },
      { effectiveFrom: "2026-12-10", amountCents: 60000 },
    ];
    expect(amountForCycle(amounts, "2026-11-10")).toBe(50000);
    expect(amountForCycle(amounts, "2026-12-10")).toBe(60000);
    const r = envelopeRemaining({ startedOn: "2026-10-10", today: "2026-11-25", amounts, spentCents: 42000 });
    expect(r).toMatchObject({ fundedCents: 100000, remainingCents: 58000, currentAmountCents: 50000 });
  });
});

describe("pessoas (RN-09, RN-10)", () => {
  it("T5: sobra do caixa do familiar liberada no fim do dia, idempotente", () => {
    const movs = [
      { date: "2026-12-08", amountCents: 130000 },
      { date: "2026-12-08", amountCents: -125000 },
    ];
    expect(surplusReleasesDue(movs, "2026-12-08")).toEqual([]);
    expect(surplusReleasesDue(movs, "2026-12-09")).toEqual([{ date: "2026-12-08", amountCents: 5000 }]);
    expect(surplusReleasesDue([...movs, { date: "2026-12-08", amountCents: -5000 }], "2026-12-20")).toEqual([]);
  });
  it("Parceiro: itens pendentes e compensação líquida do ciclo", () => {
    const cycle = { start: "2026-11-10", end: "2026-12-09" };
    const s = personSummary(
      [
        { id: "1", date: "2026-11-12", amountCents: 4500, settleMode: "item", settled: false, description: "água" },
        { id: "2", date: "2026-11-12", amountCents: -60000, settleMode: "item", settled: true, description: "aluguel" },
        { id: "3", date: "2026-11-20", amountCents: 3000, settleMode: "cycle", settled: false, description: "pets" },
        { id: "4", date: "2026-11-21", amountCents: -5000, settleMode: "cycle", settled: false, description: "parcela" },
      ],
      cycle,
    );
    expect(s.pendingItems.map((p) => p.id)).toEqual(["1"]);
    expect(s.cycleNetCents).toBe(-2000);
  });
});

describe("reserva (RN-14)", () => {
  it("custo essencial é estimativa com menos de 3 ciclos; meta de 6 meses", () => {
    expect(essentialMonthlyCost([300000, 320000])).toEqual({ costCents: 310000, estimate: true, cycles: 2 });
    const cost = essentialMonthlyCost([300000, 320000, 310000]);
    expect(cost.estimate).toBe(false);
    expect(reserveStatus({ reservaCents: 930000, essentialCostCents: cost.costCents, months: 6 })).toEqual({ targetCents: 1860000, progressMonths: 3, ratio: 0.5 });
    expect(reservaYield(1003120, 1000000)).toBe(3120);
  });
});
