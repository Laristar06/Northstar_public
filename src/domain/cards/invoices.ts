import { addDays, addMonths, compare, dayOfMonth, makeDate, parts, type LocalDate } from "../dates/dates";
import { nextBusinessDay, previousBusinessDay, subtractBusinessDays, type Calendar, type DayRule } from "../dates/calendar";
import { paydayInMonth } from "../dates/cycles";

/**
 * Faturas de cartão (RN-04, RN-05).
 *
 * Fechamento = vencimento − N dias (úteis ou corridos).
 * Regra do dia do fechamento: o cenário T2 (compra em 04/12 com fechamento em 04/12 cai na
 * fatura seguinte) define que a compra feita NO dia do fechamento já vai para a próxima
 * fatura. Configurável por cartão até a validação com as faturas reais (⏳ Fase 4).
 */
export type CardRules = {
  dueDay: number;
  closingOffset: number;
  closingOffsetUnit: "business_days" | "calendar_days";
  dueAdjustment: DayRule;
  plannedPaymentRule: "on_due" | "on_payday" | "fixed_day";
  plannedPaymentDay?: number | null;
  /** true: compra no dia do fechamento vai para a fatura seguinte (T2). */
  closingDayGoesToNext?: boolean;
  salaryDay?: number;
};

export type InvoiceDates = {
  /** Primeiro dia do mês de vencimento: identifica a fatura. */
  referenceMonth: LocalDate;
  dueDate: LocalDate;
  closingDate: LocalDate;
  plannedPaymentDate: LocalDate;
};

export function invoiceDates(rules: CardRules, referenceMonth: LocalDate, cal: Calendar): InvoiceDates {
  const { year, month } = parts(referenceMonth);
  const nominalDue = dayOfMonth(year, month, rules.dueDay);
  const dueDate =
    rules.dueAdjustment === "next"
      ? nextBusinessDay(nominalDue, cal)
      : rules.dueAdjustment === "previous"
        ? previousBusinessDay(nominalDue, cal)
        : nominalDue;
  const closingDate =
    rules.closingOffsetUnit === "business_days"
      ? subtractBusinessDays(dueDate, rules.closingOffset, cal)
      : addDays(dueDate, -rules.closingOffset);
  let plannedPaymentDate: LocalDate;
  if (rules.plannedPaymentRule === "on_payday") {
    const payday = paydayInMonth(year, month, cal, rules.salaryDay);
    plannedPaymentDate = compare(payday, dueDate) <= 0 ? payday : dueDate;
  } else if (rules.plannedPaymentRule === "fixed_day" && rules.plannedPaymentDay) {
    const fixed = previousBusinessDay(dayOfMonth(year, month, rules.plannedPaymentDay), cal);
    plannedPaymentDate = compare(fixed, dueDate) <= 0 ? fixed : dueDate;
  } else {
    plannedPaymentDate = dueDate;
  }
  return { referenceMonth: makeDate(year, month, 1), dueDate, closingDate, plannedPaymentDate };
}

function belongs(purchase: LocalDate, closing: LocalDate, closingDayGoesToNext: boolean): boolean {
  const c = compare(purchase, closing);
  return closingDayGoesToNext ? c < 0 : c <= 0;
}

/** Fatura em que uma compra cai (RN-05). Escolhe a mais provável sem aviso. */
export function invoiceForPurchase(rules: CardRules, purchase: LocalDate, cal: Calendar): InvoiceDates {
  const toNext = rules.closingDayGoesToNext ?? true;
  const { year, month } = parts(purchase);
  let ref = makeDate(year, month, 1);
  // A fatura do próprio mês pode já ter fechado; no máximo 3 meses à frente.
  for (let i = 0; i < 4; i++) {
    const inv = invoiceDates(rules, ref, cal);
    if (belongs(purchase, inv.closingDate, toNext)) return inv;
    ref = addMonths(ref, 1);
  }
  throw new Error("Não foi possível determinar a fatura");
}

/** Fatura de uma referência ajustada para uma data de fechamento real (a importada prevalece). */
export function withActualClosing(inv: InvoiceDates, closingActual: LocalDate | null): InvoiceDates {
  return closingActual ? { ...inv, closingDate: closingActual } : inv;
}
