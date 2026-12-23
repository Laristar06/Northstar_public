/**
 * Datas de negócio sem fuso: sempre "AAAA-MM-DD".
 * O fuso de referência (America/Sao_Paulo) só entra em `today()`.
 * Toda a aritmética é feita em UTC para não sofrer com horário de verão.
 */
export type LocalDate = string;

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

export class DateError extends Error {}

function toUtc(date: LocalDate): Date {
  const m = ISO.exec(date);
  if (!m) throw new DateError(`Data inválida: ${date}`);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.toISOString().slice(0, 10) !== date) throw new DateError(`Data inválida: ${date}`);
  return d;
}

function fromUtc(d: Date): LocalDate {
  return d.toISOString().slice(0, 10);
}

export function isLocalDate(value: string): boolean {
  try {
    toUtc(value);
    return true;
  } catch {
    return false;
  }
}

export function makeDate(year: number, month: number, day: number): LocalDate {
  return fromUtc(new Date(Date.UTC(year, month - 1, day)));
}

export function parts(date: LocalDate): { year: number; month: number; day: number } {
  const d = toUtc(date);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return fromUtc(d);
}

/** Soma meses mantendo o dia; se o mês não tem o dia, usa o último dia do mês. */
export function addMonths(date: LocalDate, months: number): LocalDate {
  const { year, month, day } = parts(date);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = daysInMonth(target.getUTCFullYear(), target.getUTCMonth() + 1);
  return makeDate(target.getUTCFullYear(), target.getUTCMonth() + 1, Math.min(day, last));
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Dia no mês, limitado ao último dia (dia 31 em fevereiro → 28/29). */
export function dayOfMonth(year: number, month: number, day: number): LocalDate {
  return makeDate(year, month, Math.min(day, daysInMonth(year, month)));
}

/** 0 = domingo … 6 = sábado. */
export function weekday(date: LocalDate): number {
  return toUtc(date).getUTCDay();
}

export function compare(a: LocalDate, b: LocalDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function diffDays(from: LocalDate, to: LocalDate): number {
  return Math.round((toUtc(to).getTime() - toUtc(from).getTime()) / 86_400_000);
}

export function maxDate(...dates: LocalDate[]): LocalDate {
  return dates.reduce((a, b) => (a > b ? a : b));
}

export function minDate(...dates: LocalDate[]): LocalDate {
  return dates.reduce((a, b) => (a < b ? a : b));
}

export function firstOfMonth(date: LocalDate): LocalDate {
  const { year, month } = parts(date);
  return makeDate(year, month, 1);
}

/** "Hoje" no fuso de referência. */
export function today(now: Date = new Date()): LocalDate {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

export function formatShort(date: LocalDate): string {
  const { day, month } = parts(date);
  return `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}`;
}

export function formatLong(date: LocalDate): string {
  const { day, month, year } = parts(date);
  return `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${year}`;
}

export function monthLabel(date: LocalDate): string {
  const { month, year } = parts(date);
  return `${MONTHS[month - 1]}/${String(year).slice(2)}`;
}
