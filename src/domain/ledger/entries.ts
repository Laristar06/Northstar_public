import { cents, splitByPercent } from "../money/money";

/**
 * Partidas dobradas: todo evento é um conjunto de lançamentos que somam zero.
 * Sinal: + aumenta o que você tem ou gasta (ativo, despesa);
 *        − aumenta o que você deve ou recebe (dívida, dinheiro de terceiros, receita).
 * Estas funções só montam os lançamentos; a persistência fica nos casos de uso.
 */
export type EntryKind =
  | "purchase"
  | "income"
  | "transfer"
  | "card_payment"
  | "refund"
  | "third_party_in"
  | "third_party_out"
  | "surplus_release"
  | "settlement"
  | "investment_yield"
  | "opening_balance"
  | "adjustment";

export type SettleMode = "item" | "cycle";

export type PostingDraft = {
  accountId: string;
  amountCents: number;
  invoiceId?: string | null;
  settleMode?: SettleMode | null;
};

export type EntryDraft = { kind: EntryKind; postings: PostingDraft[] };

export class LedgerError extends Error {}

function positive(value: number, what: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new LedgerError(`${what} deve ser um valor positivo em centavos`);
  return value;
}

export function assertBalanced(postings: readonly PostingDraft[]): void {
  if (postings.length < 2) throw new LedgerError("Um evento precisa de pelo menos dois lançamentos");
  let total = 0;
  for (const p of postings) {
    if (!Number.isSafeInteger(p.amountCents) || p.amountCents === 0) throw new LedgerError("Lançamento com valor inválido");
    total += p.amountCents;
  }
  if (total !== 0) throw new LedgerError(`Evento não fecha: soma ${total}`);
}

function entry(kind: EntryKind, postings: PostingDraft[]): EntryDraft {
  const merged = postings.filter((p) => p.amountCents !== 0);
  assertBalanced(merged);
  return { kind, postings: merged };
}

export type Source = { accountId: string; invoiceId?: string | null };

export type Split = {
  /** Conta "Acerto com <pessoa>". */
  personAccountId: string;
  /** Sua parte em % (padrão 50). */
  myPercent: number;
  settleMode: SettleMode;
};

/** Divide um total em [sua parte, parte da outra pessoa]; o centavo extra fica com você. */
export function splitShares(totalCents: number, myPercent: number): { mine: number; other: number } {
  const [mine, other] = splitByPercent(cents(totalCents), [myPercent, 100 - myPercent]);
  return { mine: mine ?? 0, other: other ?? 0 };
}

/**
 * Compra paga por você (conta ou cartão), opcionalmente dividida.
 * A despesa registra só a sua parte (RN-01.1); a outra parte vira valor a receber.
 */
export function purchase(args: { categoryId: string; from: Source; totalCents: number; split?: Split | null }): EntryDraft {
  const total = positive(args.totalCents, "Valor");
  const postings: PostingDraft[] = [];
  if (args.split) {
    const { mine, other } = splitShares(total, args.split.myPercent);
    postings.push({ accountId: args.categoryId, amountCents: mine });
    postings.push({ accountId: args.split.personAccountId, amountCents: other, settleMode: args.split.settleMode });
  } else {
    postings.push({ accountId: args.categoryId, amountCents: total });
  }
  postings.push({ accountId: args.from.accountId, amountCents: -total, invoiceId: args.from.invoiceId ?? null });
  return entry("purchase", postings);
}

/** Compra paga por outra pessoa (cartão do parceiro, aluguel): só a sua parte, que você passa a dever (RN-10). */
export function purchasePaidByOther(args: { categoryId: string; totalCents: number; split: Split }): EntryDraft {
  const total = positive(args.totalCents, "Valor");
  const { mine } = splitShares(total, args.split.myPercent);
  return entry("purchase", [
    { accountId: args.categoryId, amountCents: mine },
    { accountId: args.split.personAccountId, amountCents: -mine, settleMode: args.split.settleMode },
  ]);
}

export function income(args: { accountId: string; categoryId: string; amountCents: number }): EntryDraft {
  const amount = positive(args.amountCents, "Valor");
  return entry("income", [
    { accountId: args.accountId, amountCents: amount },
    { accountId: args.categoryId, amountCents: -amount },
  ]);
}

/** Transferência entre contas próprias, inclusive aporte e resgate (RN-06). Nunca é receita nem despesa. */
export function transfer(args: { fromAccountId: string; toAccountId: string; amountCents: number }): EntryDraft {
  const amount = positive(args.amountCents, "Valor");
  if (args.fromAccountId === args.toAccountId) throw new LedgerError("Origem e destino iguais");
  return entry("transfer", [
    { accountId: args.toAccountId, amountCents: amount },
    { accountId: args.fromAccountId, amountCents: -amount },
  ]);
}

/** Pagamento de fatura: transferência da conta para o cartão (RN-05). */
export function cardPayment(args: { fromAccountId: string; cardAccountId: string; invoiceId: string; amountCents: number }): EntryDraft {
  const amount = positive(args.amountCents, "Valor");
  return entry("card_payment", [
    { accountId: args.cardAccountId, amountCents: amount, invoiceId: args.invoiceId },
    { accountId: args.fromAccountId, amountCents: -amount },
  ]);
}

/**
 * Estorno (RN-08): reverte proporcionalmente os lançamentos de despesa e de rateio da compra
 * original e devolve o valor à origem (conta ou fatura em que o banco lançar).
 */
export function refund(args: {
  original: readonly PostingDraft[];
  sourceAccountId: string;
  amountCents: number;
  alreadyRefundedCents: number;
  to: Source;
}): EntryDraft {
  const amount = positive(args.amountCents, "Valor do estorno");
  const sourceTotal = -args.original
    .filter((p) => p.accountId === args.sourceAccountId)
    .reduce((a, p) => a + p.amountCents, 0);
  if (sourceTotal <= 0) throw new LedgerError("Compra original sem origem de pagamento");
  if (amount + args.alreadyRefundedCents > sourceTotal)
    throw new LedgerError("A soma dos estornos não pode passar do valor da compra");
  const others = args.original.filter((p) => p.accountId !== args.sourceAccountId);
  const reversed: PostingDraft[] = [];
  let allocated = 0;
  others.forEach((p, i) => {
    const share = i === others.length - 1 ? amount - allocated : Math.round((p.amountCents * amount) / sourceTotal);
    allocated += share;
    reversed.push({ accountId: p.accountId, amountCents: -share, settleMode: p.settleMode ?? null });
  });
  return entry("refund", [...reversed, { accountId: args.to.accountId, amountCents: amount, invoiceId: args.to.invoiceId ?? null }]);
}

/** Entrada do familiar (RN-09): sua parte vira receita, o resto entra no caixa do familiar. */
export function thirdPartyIn(args: {
  accountId: string;
  totalCents: number;
  myIncomeCents: number;
  incomeCategoryId: string;
  thirdPartyAccountId: string;
}): EntryDraft {
  const total = positive(args.totalCents, "Valor");
  const mine = Math.min(Math.max(args.myIncomeCents, 0), total);
  return entry("third_party_in", [
    { accountId: args.accountId, amountCents: total },
    { accountId: args.incomeCategoryId, amountCents: -mine },
    { accountId: args.thirdPartyAccountId, amountCents: -(total - mine) },
  ]);
}

/** Pagamento com o dinheiro do familiar: sai do caixa dele, não é despesa sua (RN-09). */
export function thirdPartyOut(args: { thirdPartyAccountId: string; fromAccountId: string; amountCents: number }): EntryDraft {
  const amount = positive(args.amountCents, "Valor");
  return entry("third_party_out", [
    { accountId: args.thirdPartyAccountId, amountCents: amount },
    { accountId: args.fromAccountId, amountCents: -amount },
  ]);
}

/** Liberação da sobra do caixa do familiar como receita "Ajuda familiar". */
export function surplusRelease(args: { thirdPartyAccountId: string; incomeCategoryId: string; amountCents: number }): EntryDraft {
  const amount = positive(args.amountCents, "Valor");
  return entry("surplus_release", [
    { accountId: args.thirdPartyAccountId, amountCents: amount },
    { accountId: args.incomeCategoryId, amountCents: -amount },
  ]);
}

/**
 * Acerto com uma pessoa (RN-10). `direction`:
 * - "receive": a pessoa te paga (o saldo a receber diminui);
 * - "pay": você paga a pessoa (o que você devia diminui).
 */
export function settlement(args: { personAccountId: string; accountId: string; amountCents: number; direction: "receive" | "pay" }): EntryDraft {
  const amount = positive(args.amountCents, "Valor");
  const sign = args.direction === "receive" ? 1 : -1;
  return entry("settlement", [
    { accountId: args.accountId, amountCents: sign * amount },
    { accountId: args.personAccountId, amountCents: -sign * amount },
  ]);
}

/** Rendimento da Reserva: receita "Rendimentos". Valor negativo = perda. */
export function investmentYield(args: { investmentAccountId: string; incomeCategoryId: string; amountCents: number }): EntryDraft {
  if (!Number.isSafeInteger(args.amountCents) || args.amountCents === 0) throw new LedgerError("Rendimento inválido");
  return entry("investment_yield", [
    { accountId: args.investmentAccountId, amountCents: args.amountCents },
    { accountId: args.incomeCategoryId, amountCents: -args.amountCents },
  ]);
}

/** Saldo inicial de uma conta (contrapartida em "Saldos iniciais"). Pode ser negativo (cartão). */
export function openingBalance(args: { accountId: string; equityAccountId: string; amountCents: number; invoiceId?: string | null }): EntryDraft {
  if (!Number.isSafeInteger(args.amountCents) || args.amountCents === 0) throw new LedgerError("Saldo inicial inválido");
  return entry("opening_balance", [
    { accountId: args.accountId, amountCents: args.amountCents, invoiceId: args.invoiceId ?? null },
    { accountId: args.equityAccountId, amountCents: -args.amountCents },
  ]);
}

/** Ajuste manual (ex.: devolver ao caixa do familiar um valor liberado por engano, RN-09). */
export function adjustment(postings: PostingDraft[]): EntryDraft {
  return entry("adjustment", postings);
}

/** Valor "de face" de um evento: soma dos lançamentos positivos. */
export function entryAmount(postings: readonly PostingDraft[]): number {
  return postings.reduce((a, p) => a + (p.amountCents > 0 ? p.amountCents : 0), 0);
}
