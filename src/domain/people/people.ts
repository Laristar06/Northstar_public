import { compare, type LocalDate } from "../dates/dates";

/**
 * Caixa do familiar (RN-09): a sobra que resta no fim do dia vira receita "Ajuda familiar".
 * `movements` são as variações do dinheiro do familiar em suas mãos, já com as liberações anteriores:
 * + entrou dinheiro do familiar, − saiu (pagamento ou liberação).
 * Retorna as liberações devidas, datadas no próprio dia (fim do dia), para dias anteriores a hoje.
 * Idempotente: depois de gravadas, as liberações zeram o saldo do dia e nada mais é devido.
 */
export function surplusReleasesDue(movements: ReadonlyArray<{ date: LocalDate; amountCents: number }>, today: LocalDate): Array<{ date: LocalDate; amountCents: number }> {
  const byDay = new Map<LocalDate, number>();
  for (const m of movements) byDay.set(m.date, (byDay.get(m.date) ?? 0) + m.amountCents);
  const days = [...byDay.keys()].sort(compare);
  const due: Array<{ date: LocalDate; amountCents: number }> = [];
  let balance = 0;
  for (const day of days) {
    balance += byDay.get(day) ?? 0;
    if (compare(day, today) < 0 && balance > 0) {
      due.push({ date: day, amountCents: balance });
      balance = 0;
    }
  }
  return due;
}

/**
 * Acerto com uma pessoa (RN-10).
 * Convenção da conta "Acerto com X": + a pessoa te deve, − você deve a ela.
 */
export type PersonPosting = {
  id: string;
  date: LocalDate;
  amountCents: number;
  settleMode: "item" | "cycle" | null;
  settled: boolean;
  description: string;
};

export type PersonSummary = {
  /** Itens do modo "item a item" ainda não quitados. */
  pendingItems: PersonPosting[];
  /** Valor líquido da compensação do ciclo (modo "ciclo"). */
  cycleNetCents: number;
  /** Saldo total (+ a pessoa te deve). */
  balanceCents: number;
};

export function personSummary(postings: readonly PersonPosting[], cycle: { start: LocalDate; end: LocalDate }): PersonSummary {
  const pendingItems = postings.filter((p) => p.settleMode === "item" && !p.settled);
  const cycleNetCents = postings
    .filter((p) => p.settleMode === "cycle" && !p.settled && compare(p.date, cycle.start) >= 0 && compare(p.date, cycle.end) <= 0)
    .reduce((a, p) => a + p.amountCents, 0);
  const balanceCents = postings.reduce((a, p) => a + p.amountCents, 0);
  return { pendingItems, cycleNetCents, balanceCents };
}

/** Texto de quem deve a quem. */
export function whoOwes(balanceCents: number): "zero" | "they_owe" | "you_owe" {
  if (balanceCents === 0) return "zero";
  return balanceCents > 0 ? "they_owe" : "you_owe";
}
