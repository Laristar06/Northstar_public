/**
 * Reserva de emergência (RN-14).
 */
export const DEFAULT_RESERVE_MONTHS = 6;

/** Custo essencial mensal: média das despesas essenciais dos últimos ciclos FECHADOS (até 6). */
export function essentialMonthlyCost(closedCycleEssentialCents: readonly number[]): { costCents: number; estimate: boolean; cycles: number } {
  const last = closedCycleEssentialCents.slice(-6);
  if (last.length === 0) return { costCents: 0, estimate: true, cycles: 0 };
  return {
    costCents: Math.round(last.reduce((a, b) => a + b, 0) / last.length),
    estimate: last.length < 3,
    cycles: last.length,
  };
}

export function reserveStatus(args: { reservaCents: number; essentialCostCents: number; months: number }): {
  targetCents: number;
  progressMonths: number | null;
  ratio: number | null;
} {
  const targetCents = args.essentialCostCents * args.months;
  if (args.essentialCostCents <= 0) return { targetCents, progressMonths: null, ratio: null };
  return {
    targetCents,
    progressMonths: Math.floor((args.reservaCents / args.essentialCostCents) * 10) / 10,
    ratio: targetCents > 0 ? Math.min(args.reservaCents / targetCents, 1) : null,
  };
}

/** Rentabilidade = saldo real − (aportes − resgates) acumulados. */
export function reservaYield(realBalanceCents: number, netContributionsCents: number): number {
  return realBalanceCents - netContributionsCents;
}
