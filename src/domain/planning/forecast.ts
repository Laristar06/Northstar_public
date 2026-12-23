import { compare, type LocalDate } from "../dates/dates";
import { cycleOf, cyclesBetween, nextCycle, type Cycle } from "../dates/cycles";

/**
 * Projeção e Livre para gastar (RN-11).
 * Entradas e saídas são movimentos de CAIXA nas contas correntes (Banco Principal, Nubank).
 */
export type CashMovement = {
  /** Data de caixa: data do lançamento em conta; pagamento planejado da fatura no cartão. */
  date: LocalDate;
  /** + entra na conta corrente, − sai. */
  amountCents: number;
  label: string;
  /** previsto (inclui "em atraso") ou confirmado */
  status: "planned" | "confirmed";
};

export type FreeToSpendInput = {
  today: LocalDate;
  /** Σ lançamentos confirmados das contas correntes até hoje (Reserva fora). */
  bankBalancesCents: number;
  /** Restante de cada envelope no ciclo (pode ser negativo). */
  envelopeRemainingCents: readonly number[];
  /** Dinheiro do familiar em suas mãos (positivo). */
  thirdPartyCashCents: number;
  /** Saídas previstas e em atraso (não confirmadas), com data de caixa. */
  plannedOutflows: readonly CashMovement[];
  /** Salário já recebido que pertence a um ciclo futuro. */
  earlySalaryCents: number;
  /** O que você deve a pessoas (acertos pendentes, positivo). */
  owedToOthersCents: number;
};

export type FreeToSpend = {
  cycle: Cycle;
  freeCents: number;
  parts: {
    bank: number;
    envelopes: number;
    thirdParty: number;
    commitments: number;
    earlySalary: number;
    owedToOthers: number;
  };
};

export function freeToSpend(input: FreeToSpendInput): FreeToSpend {
  const cycle = cycleOf(input.today);
  // Envelope negativo não "devolve" dinheiro: o excedente já saiu do saldo (RN-12).
  const envelopes = input.envelopeRemainingCents.reduce((a, r) => a + Math.max(r, 0), 0);
  // Em atraso continua descontando (RN-07.4): qualquer saída prevista até o fim do ciclo.
  const commitments = input.plannedOutflows
    .filter((m) => m.status === "planned" && m.amountCents < 0 && compare(m.date, cycle.end) <= 0)
    .reduce((a, m) => a - m.amountCents, 0);
  const parts = {
    bank: input.bankBalancesCents,
    envelopes,
    thirdParty: Math.max(input.thirdPartyCashCents, 0),
    commitments,
    earlySalary: Math.max(input.earlySalaryCents, 0),
    owedToOthers: Math.max(input.owedToOthersCents, 0),
  };
  return {
    cycle,
    freeCents: parts.bank - parts.envelopes - parts.thirdParty - parts.commitments - parts.earlySalary - parts.owedToOthers,
    parts,
  };
}

export type CycleProjection = {
  cycle: Cycle;
  inflowsCents: number;
  outflowsCents: number;
  endBalanceCents: number;
  /** Ciclos distantes (além do próximo) são estimativa. */
  estimate: boolean;
};

/**
 * Projeção por ciclo até o horizonte: saldo atual + movimentos previstos.
 * Previstos em atraso (data anterior a hoje) entram no ciclo atual.
 */
export function project(today: LocalDate, startBalanceCents: number, planned: readonly CashMovement[], horizon: LocalDate): CycleProjection[] {
  const current = cycleOf(today);
  const cycles = cyclesBetween(current, cycleOf(horizon));
  const next = nextCycle(current);
  let balance = startBalanceCents;
  return cycles.map((cycle) => {
    let inflows = 0;
    let outflows = 0;
    for (const m of planned) {
      if (m.status !== "planned") continue;
      const date = compare(m.date, today) < 0 ? today : m.date;
      if (compare(date, cycle.start) < 0 || compare(date, cycle.end) > 0) continue;
      if (m.amountCents >= 0) inflows += m.amountCents;
      else outflows -= m.amountCents;
    }
    balance += inflows - outflows;
    return { cycle, inflowsCents: inflows, outflowsCents: outflows, endBalanceCents: balance, estimate: compare(cycle.start, next.start) > 0 };
  });
}

/** Comprometido para o próximo ciclo e os seguintes: saídas previstas depois do ciclo atual. */
export function committedAhead(today: LocalDate, planned: readonly CashMovement[]): { nextCycleCents: number; laterCents: number } {
  const current = cycleOf(today);
  const next = nextCycle(current);
  let nextCycleCents = 0;
  let laterCents = 0;
  for (const m of planned) {
    if (m.status !== "planned" || m.amountCents >= 0) continue;
    if (compare(m.date, next.start) >= 0 && compare(m.date, next.end) <= 0) nextCycleCents -= m.amountCents;
    else if (compare(m.date, next.end) > 0) laterCents -= m.amountCents;
  }
  return { nextCycleCents, laterCents };
}
