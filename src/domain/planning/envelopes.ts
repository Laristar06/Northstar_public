import { compare, type LocalDate } from "../dates/dates";
import { cycleOf, cyclesBetween } from "../dates/cycles";

/**
 * Envelopes (RN-12): valor por ciclo com vigência; a sobra acumula.
 * restante = Σ valores dos ciclos desde o início − Σ despesas (sua parte) das categorias vinculadas.
 */
export type EnvelopeAmount = { effectiveFrom: LocalDate; amountCents: number };

export function amountForCycle(amounts: readonly EnvelopeAmount[], cycleStart: LocalDate): number {
  let current = 0;
  let best: LocalDate | null = null;
  for (const a of amounts) {
    if (compare(a.effectiveFrom, cycleStart) <= 0 && (best === null || compare(a.effectiveFrom, best) > 0)) {
      best = a.effectiveFrom;
      current = a.amountCents;
    }
  }
  return current;
}

export function envelopeRemaining(args: {
  startedOn: LocalDate;
  today: LocalDate;
  amounts: readonly EnvelopeAmount[];
  /** Despesas (sua parte) das categorias vinculadas, do início até hoje. */
  spentCents: number;
}): { fundedCents: number; spentCents: number; remainingCents: number; currentAmountCents: number } {
  const cycles = cyclesBetween(cycleOf(args.startedOn), cycleOf(args.today));
  const funded = cycles.reduce((a, c) => a + amountForCycle(args.amounts, c.start), 0);
  return {
    fundedCents: funded,
    spentCents: args.spentCents,
    remainingCents: funded - args.spentCents,
    currentAmountCents: amountForCycle(args.amounts, cycleOf(args.today).start),
  };
}
