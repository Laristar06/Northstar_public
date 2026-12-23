import { addDays, addMonths, compare, dayOfMonth, makeDate, maxDate, parts, weekday, type LocalDate } from "../dates/dates";
import { adjustToBusinessDay, type Calendar, type DayRule } from "../dates/calendar";
import { cycleOf, nextCycle } from "../dates/cycles";

/** Recorrências (RN-07). */
export type RecurrenceRule = {
  frequency: "monthly" | "weekly";
  day?: number | null;
  weekday?: number | null;
  businessDayRule: DayRule;
  startsOn: LocalDate;
  endsOn?: LocalDate | null;
  maxOccurrences?: number | null;
};

/** Datas de ocorrência entre `from` e `to` (inclusive), respeitando início, fim e limite. */
export function occurrences(rule: RecurrenceRule, from: LocalDate, to: LocalDate, cal: Calendar): LocalDate[] {
  const all: LocalDate[] = [];
  const end = rule.endsOn && compare(rule.endsOn, to) < 0 ? rule.endsOn : to;
  const limit = rule.maxOccurrences ?? Infinity;
  if (rule.frequency === "monthly") {
    if (!rule.day || rule.day < 1 || rule.day > 31) throw new Error("Dia do mês inválido");
    const { year, month } = parts(rule.startsOn);
    for (let m = makeDate(year, month, 1); all.length < limit; m = addMonths(m, 1)) {
      const p = parts(m);
      const nominal = dayOfMonth(p.year, p.month, rule.day);
      if (compare(nominal, rule.startsOn) < 0) continue;
      if (compare(nominal, end) > 0 && compare(adjustToBusinessDay(nominal, rule.businessDayRule, cal), end) > 0) break;
      all.push(adjustToBusinessDay(nominal, rule.businessDayRule, cal));
    }
  } else {
    if (rule.weekday == null || rule.weekday < 0 || rule.weekday > 6) throw new Error("Dia da semana inválido");
    let d = rule.startsOn;
    while (weekday(d) !== rule.weekday) d = addDays(d, 1);
    for (; compare(d, end) <= 0 && all.length < limit; d = addDays(d, 7)) all.push(d);
  }
  return all.filter((d) => compare(d, from) >= 0 && compare(d, end) <= 0);
}

/** Valor previsto de uma recorrência variável: média dos 3 últimos reais, ou o valor informado (RN-07.2). */
export function expectedAmount(mode: "fixed" | "variable", informedCents: number, lastRealCents: readonly number[]): number {
  if (mode === "fixed" || lastRealCents.length === 0) return informedCents;
  const last = lastRealCents.slice(-3);
  return Math.round(last.reduce((a, b) => a + b, 0) / last.length);
}

/**
 * Horizonte (RN-07.1): fim da última parcela ativa, com mínimo de 3 ciclos à frente do atual.
 * Todas as recorrências vão até o mesmo horizonte.
 */
export function horizonEnd(today: LocalDate, lastInstallmentDate: LocalDate | null): LocalDate {
  let c = cycleOf(today);
  for (let i = 0; i < 3; i++) c = nextCycle(c);
  const minimum = c.end;
  return lastInstallmentDate ? maxDate(minimum, cycleOf(lastInstallmentDate).end) : minimum;
}

/** Diferença entre previsto e real acima de 20% vai para a revisão (RN-07.5, T8). */
export function needsReview(expectedCents: number, realCents: number): boolean {
  if (expectedCents === 0) return realCents !== 0;
  return Math.abs(realCents - expectedCents) / Math.abs(expectedCents) > 0.2;
}
