import { diffDays, type LocalDate } from "../dates/dates";
import { needsReview } from "../planning/recurrence";
import { normalizeText } from "./text";

/**
 * Conciliação de uma linha importada (RN-13.3 a RN-13.6).
 * Ordem: (a) outra ponta de transferência → (b) Pix de pagamento de fatura →
 *        (c) previsto de recorrência → (d) lançamento manual → (e) novo.
 * Mais de um candidato no mesmo nível, ou diferença > 20% no previsto, vai para a revisão.
 */
export const WINDOW_MANUAL_DAYS = 3;
export const WINDOW_PLANNED_DAYS = 5;
export const WINDOW_TRANSFER_DAYS = 3;

export type LineToMatch = { accountId: string; date: LocalDate; amountCents: number; description: string };

export type Candidate = {
  /** Lançamento (entry) candidato. */
  entryId: string;
  accountId: string;
  date: LocalDate;
  amountCents: number;
};

export type InvoiceCandidate = { invoiceId: string; cardAccountId: string; outstandingCents: number; dueDate: LocalDate };

export type Candidates = {
  /** Lançamentos de transferência ainda sem linha importada nesta conta, ou linhas da outra conta. */
  transferLegs: Candidate[];
  /** Faturas abertas ou fechadas a pagar desta conta. */
  invoices: InvoiceCandidate[];
  /** Previstos de recorrência nesta conta. */
  planned: Candidate[];
  /** Lançamentos manuais confirmados nesta conta, ainda sem linha importada. */
  manual: Candidate[];
};

export type Decision =
  | { kind: "transfer"; entryId: string; reason: string }
  | { kind: "card_payment"; invoiceId: string; cardAccountId: string; reason: string }
  | { kind: "planned"; entryId: string; reason: string }
  | { kind: "manual"; entryId: string; reason: string }
  | { kind: "review"; reason: string; entryIds: string[] }
  | { kind: "new"; reason: string };

const within = (a: LocalDate, b: LocalDate, days: number) => Math.abs(diffDays(a, b)) <= days;

const INVOICE_HINTS = ["fatura", "pagamento cartao", "pag fat", "pgto cartao", "pagto cartao", "cartao de credito"];

export function reconcile(line: LineToMatch, c: Candidates): Decision {
  // (a) a outra ponta de uma transferência (mesmo valor com sinal, janela curta)
  const legs = c.transferLegs.filter((t) => t.amountCents === line.amountCents && within(t.date, line.date, WINDOW_TRANSFER_DAYS));
  if (legs.length === 1) return { kind: "transfer", entryId: legs[0]!.entryId, reason: "Ponta de transferência entre contas próprias" };
  if (legs.length > 1) return { kind: "review", reason: "Mais de uma transferência possível", entryIds: legs.map((l) => l.entryId) };

  // (b) Pix de pagamento de fatura: saída igual ao valor em aberto de uma fatura
  if (line.amountCents < 0) {
    const desc = normalizeText(line.description);
    const looksLikeInvoice = INVOICE_HINTS.some((h) => desc.includes(h));
    // paga-se a fatura até ~30 dias antes do vencimento (ou poucos dias depois)
    const invoices = c.invoices.filter((i) => {
      const daysBeforeDue = diffDays(line.date, i.dueDate);
      return i.outstandingCents === -line.amountCents && daysBeforeDue >= -5 && daysBeforeDue <= 35;
    });
    if (invoices.length === 1 && (looksLikeInvoice || c.invoices.length === 1))
      return { kind: "card_payment", invoiceId: invoices[0]!.invoiceId, cardAccountId: invoices[0]!.cardAccountId, reason: "Pagamento de fatura" };
    if (invoices.length > 1) return { kind: "review", reason: "Mais de uma fatura com esse valor", entryIds: [] };
    if (looksLikeInvoice && c.invoices.length > 0) return { kind: "review", reason: "Parece pagamento de fatura, mas o valor não bate", entryIds: [] };
  }

  // (c) previsto de recorrência: janela ±5; diferença até 20% casa, acima vai para a revisão
  const planned = c.planned.filter((p) => Math.sign(p.amountCents) === Math.sign(line.amountCents) && within(p.date, line.date, WINDOW_PLANNED_DAYS));
  const exactPlanned = planned.filter((p) => p.amountCents === line.amountCents);
  if (exactPlanned.length === 1) return { kind: "planned", entryId: exactPlanned[0]!.entryId, reason: "Previsto confirmado pelo extrato" };
  const closePlanned = planned.filter((p) => !needsReview(Math.abs(p.amountCents), Math.abs(line.amountCents)));
  if (exactPlanned.length > 1 || closePlanned.length > 1)
    return { kind: "review", reason: "Mais de um previsto possível", entryIds: planned.map((p) => p.entryId) };
  if (closePlanned.length === 1) return { kind: "planned", entryId: closePlanned[0]!.entryId, reason: "Previsto confirmado (valor real substitui o previsto)" };
  if (planned.length >= 1) return { kind: "review", reason: "Diferença acima de 20% em relação ao previsto", entryIds: planned.map((p) => p.entryId) };

  // (d) lançamento manual: mesmo valor e conta, janela ±3
  const manual = c.manual.filter((m) => m.amountCents === line.amountCents && within(m.date, line.date, WINDOW_MANUAL_DAYS));
  if (manual.length === 1) return { kind: "manual", entryId: manual[0]!.entryId, reason: "Lançamento manual conciliado" };
  if (manual.length > 1) return { kind: "review", reason: "Mais de um lançamento manual possível", entryIds: manual.map((m) => m.entryId) };

  // estornos e créditos em cartão vão para a revisão para vínculo manual (RN-08.8)
  const desc = normalizeText(line.description);
  if (/estorno|reembolso|devolucao|cancelamento|chargeback/.test(desc))
    return { kind: "review", reason: "Possível estorno: vincular à compra original", entryIds: [] };

  return { kind: "new", reason: "Lançamento novo" };
}

/** Regras de categorização: a primeira regra ativa (menor prioridade) cujo padrão aparece na descrição. */
export type CategorizationRule = { id: string; pattern: string; categoryId: string; priority: number; active: boolean };

export function categorize(description: string, rules: readonly CategorizationRule[]): CategorizationRule | null {
  const desc = normalizeText(description);
  return (
    [...rules]
      .filter((r) => r.active && normalizeText(r.pattern).length > 0)
      .sort((a, b) => a.priority - b.priority)
      .find((r) => desc.includes(normalizeText(r.pattern))) ?? null
  );
}

export { suggestPattern } from "./text";
