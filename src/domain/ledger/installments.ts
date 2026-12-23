import { addMonths, type LocalDate } from "../dates/dates";
import { invoiceDates, invoiceForPurchase, type CardRules, type InvoiceDates } from "../cards/invoices";
import type { Calendar } from "../dates/calendar";
import { LedgerError } from "./entries";

/** Divide o total em N parcelas inteiras; o centavo que sobra vai na 1ª. */
export function installmentAmounts(totalCents: number, count: number): number[] {
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) throw new LedgerError("Total inválido");
  if (!Number.isInteger(count) || count < 1 || count > 72) throw new LedgerError("Número de parcelas inválido");
  const base = Math.floor(totalCents / count);
  const rest = totalCents - base * count;
  return Array.from({ length: count }, (_, i) => (i === 0 ? base + rest : base));
}

export type ScheduledInstallment = { number: number; amountCents: number; date: LocalDate; invoice: InvoiceDates | null };

/**
 * Parcelas no cartão: a 1ª cai na fatura da compra, as seguintes nas faturas dos meses
 * seguintes. A data (competência) da parcela k é a data da compra + (k−1) meses, que
 * acompanha o mês da fatura em que ela é cobrada (RN-02).
 */
export function cardInstallments(rules: CardRules, purchaseDate: LocalDate, totalCents: number, count: number, cal: Calendar): ScheduledInstallment[] {
  const amounts = installmentAmounts(totalCents, count);
  const first = invoiceForPurchase(rules, purchaseDate, cal);
  return amounts.map((amountCents, i) => {
    const invoice = i === 0 ? first : invoiceDates(rules, addMonths(first.referenceMonth, i), cal);
    return { number: i + 1, amountCents, date: addMonths(purchaseDate, i), invoice };
  });
}

/** Parcelas pagas por outra pessoa (cartão do parceiro): a partir da data da 1ª parcela, mês a mês. */
export function otherPersonInstallments(firstDate: LocalDate, totalCents: number, count: number): ScheduledInstallment[] {
  return installmentAmounts(totalCents, count).map((amountCents, i) => ({
    number: i + 1,
    amountCents,
    date: addMonths(firstDate, i),
    invoice: null,
  }));
}
