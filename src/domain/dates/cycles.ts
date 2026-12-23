import { addDays, addMonths, compare, dayOfMonth, makeDate, monthLabel, parts, type LocalDate } from "./dates";
import { previousBusinessDay, type Calendar } from "./calendar";

/**
 * Ciclos (RN-03): do dia 10 ao dia 9, identificados pelo mês de início.
 * `startDay` fica parametrizado, mas o padrão do produto é 10.
 */
export const CYCLE_START_DAY = 10;

export type Cycle = { start: LocalDate; end: LocalDate };

export function cycleOf(date: LocalDate, startDay = CYCLE_START_DAY): Cycle {
  const { year, month, day } = parts(date);
  const start = day >= startDay ? makeDate(year, month, startDay) : addMonths(makeDate(year, month, startDay), -1);
  return { start, end: addDays(addMonths(start, 1), -1) };
}

export function nextCycle(cycle: Cycle): Cycle {
  return cycleOf(addDays(cycle.end, 1));
}

export function previousCycle(cycle: Cycle): Cycle {
  return cycleOf(addDays(cycle.start, -1));
}

export function cycleFromKey(key: string, startDay = CYCLE_START_DAY): Cycle {
  const m = /^(\d{4})-(\d{2})$/.exec(key);
  if (!m) throw new Error(`Ciclo inválido: ${key}`);
  return cycleOf(makeDate(Number(m[1]), Number(m[2]), startDay), startDay);
}

/** "2026-11" para o ciclo que começa em 10/11/2026. */
export function cycleKey(cycle: Cycle): string {
  return cycle.start.slice(0, 7);
}

export function cycleLabel(cycle: Cycle): string {
  return `Ciclo ${monthLabel(cycle.start)}`;
}

export function inCycle(date: LocalDate, cycle: Cycle): boolean {
  return compare(date, cycle.start) >= 0 && compare(date, cycle.end) <= 0;
}

export function cyclesBetween(from: Cycle, to: Cycle): Cycle[] {
  const out: Cycle[] = [];
  for (let c = from; compare(c.start, to.start) <= 0; c = nextCycle(c)) out.push(c);
  return out;
}

/** Dia do salário no mês: dia `salaryDay`, ajustado para o dia útil anterior (RN-04, T9). */
export function paydayInMonth(year: number, month: number, cal: Calendar, salaryDay = CYCLE_START_DAY): LocalDate {
  return previousBusinessDay(dayOfMonth(year, month, salaryDay), cal);
}

/**
 * Competência do salário: um salário pago antes do dia 10 por causa de fim de
 * semana/feriado pertence ao ciclo que começa no dia 10 daquele mês.
 */
export function salaryCycle(paidOn: LocalDate, cal: Calendar, salaryDay = CYCLE_START_DAY): Cycle {
  const { year, month } = parts(paidOn);
  const payday = paydayInMonth(year, month, cal, salaryDay);
  if (paidOn === payday) return cycleOf(makeDate(year, month, salaryDay));
  return cycleOf(paidOn);
}
