import { addDays, makeDate, parts, weekday, type LocalDate } from "./dates";

/**
 * Calendário de dias úteis (RN-04).
 * Dia útil = segunda a sexta, exceto feriados nacionais e feriados extras cadastrados.
 * Feriados nacionais por lei: fixos + Sexta-feira Santa (móvel).
 * Carnaval e Corpus Christi não são feriados nacionais por lei, mas os bancos não
 * abrem: entram como feriados "extras" sugeridos (ver `bankHolidaySuggestions`).
 */
export type Calendar = { isHoliday(date: LocalDate): boolean };

const FIXED: Array<[number, number, string]> = [
  [1, 1, "Confraternização Universal"],
  [4, 21, "Tiradentes"],
  [5, 1, "Dia do Trabalho"],
  [9, 7, "Independência"],
  [10, 12, "Nossa Senhora Aparecida"],
  [11, 2, "Finados"],
  [11, 15, "Proclamação da República"],
  [11, 20, "Dia Nacional de Zumbi e da Consciência Negra"],
  [12, 25, "Natal"],
];

/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher). */
export function easter(year: number): LocalDate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return makeDate(year, month, day);
}

export function nationalHolidays(year: number): Array<{ date: LocalDate; name: string }> {
  const list = FIXED.map(([month, day, name]) => ({ date: makeDate(year, month, day), name }));
  list.push({ date: addDays(easter(year), -2), name: "Sexta-feira Santa" });
  return list.sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** Dias sem expediente bancário que não são feriados nacionais por lei. */
export function bankHolidaySuggestions(year: number): Array<{ date: LocalDate; name: string }> {
  const e = easter(year);
  return [
    { date: addDays(e, -48), name: "Carnaval (segunda)" },
    { date: addDays(e, -47), name: "Carnaval (terça)" },
    { date: addDays(e, 60), name: "Corpus Christi" },
  ];
}

export function makeCalendar(extraHolidays: Iterable<LocalDate> = []): Calendar {
  const extras = new Set(extraHolidays);
  const cache = new Map<number, Set<LocalDate>>();
  return {
    isHoliday(date) {
      if (extras.has(date)) return true;
      const { year } = parts(date);
      let set = cache.get(year);
      if (!set) {
        set = new Set(nationalHolidays(year).map((h) => h.date));
        cache.set(year, set);
      }
      return set.has(date);
    },
  };
}

export function isBusinessDay(date: LocalDate, cal: Calendar): boolean {
  const wd = weekday(date);
  return wd !== 0 && wd !== 6 && !cal.isHoliday(date);
}

/** O próprio dia, se útil; senão o dia útil anterior (salário, RN-04). */
export function previousBusinessDay(date: LocalDate, cal: Calendar): LocalDate {
  let d = date;
  while (!isBusinessDay(d, cal)) d = addDays(d, -1);
  return d;
}

/** O próprio dia, se útil; senão o dia útil seguinte (vencimento, RN-04). */
export function nextBusinessDay(date: LocalDate, cal: Calendar): LocalDate {
  let d = date;
  while (!isBusinessDay(d, cal)) d = addDays(d, 1);
  return d;
}

/** Volta N dias úteis a partir de `date` (sem contar o próprio dia). */
export function subtractBusinessDays(date: LocalDate, n: number, cal: Calendar): LocalDate {
  let d = date;
  let left = n;
  while (left > 0) {
    d = addDays(d, -1);
    if (isBusinessDay(d, cal)) left--;
  }
  return d;
}

export type DayRule = "previous" | "next" | "none";

export function adjustToBusinessDay(date: LocalDate, rule: DayRule, cal: Calendar): LocalDate {
  if (rule === "previous") return previousBusinessDay(date, cal);
  if (rule === "next") return nextBusinessDay(date, cal);
  return date;
}
