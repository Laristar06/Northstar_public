/**
 * Dinheiro em centavos inteiros.
 * Nunca usar ponto flutuante para valores. `Cents` é um inteiro seguro.
 */
export type Cents = number & { readonly __brand: "Cents" };

export class MoneyError extends Error {}

export function cents(value: number): Cents {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(`Valor em centavos inválido: ${value}`);
  }
  return value as Cents;
}

/**
 * Converte texto digitado em pt-BR ("1.234,56", "R$ 90,01", "-45", "0,5") para centavos.
 * Rejeita mais de 2 casas decimais em vez de arredondar silenciosamente.
 */
export function parseBRL(input: string): Cents {
  const raw = input.replace(/R\$\s?/i, "").replace(/\s/g, "").trim();
  const match = /^(-)?(\d{1,3}(?:\.\d{3})*|\d+)(?:,(\d{1,2}))?$/.exec(raw);
  if (!match) {
    throw new MoneyError(`Valor inválido: "${input}"`);
  }
  const [, sign, intPart = "0", decPart = ""] = match;
  const units = Number(intPart.replace(/\./g, ""));
  const fraction = Number(decPart.padEnd(2, "0"));
  const total = units * 100 + fraction;
  return cents(sign ? -total : total);
}

const formatter = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Formata centavos como BRL ("R$ 1.234,56"). Sinal tratado pela UI (cor nunca sozinha). */
export function formatBRL(value: Cents): string {
  // Divisão só na borda de exibição; o valor exato continua inteiro.
  return formatter.format(value / 100).replace(/ /g, " ");
}

/**
 * Divide um valor em partes por percentual (o rateio é armazenado como percentual).
 * O centavo excedente vai para a primeira parte, que é sempre "Eu".
 * Ex.: 9001 em [50, 50] → [4501, 4500].
 */
export function splitByPercent(total: Cents, percents: readonly number[]): Cents[] {
  if (percents.length === 0) {
    throw new MoneyError("Rateio sem partes");
  }
  const sum = percents.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 100) > 1e-9 || percents.some((p) => p < 0)) {
    throw new MoneyError(`Percentuais devem somar 100 (soma: ${sum})`);
  }
  const sign = total < 0 ? -1 : 1;
  const abs = Math.abs(total);
  const parts = percents.map((p) => Math.floor((abs * p) / 100));
  const remainder = abs - parts.reduce((a, b) => a + b, 0);
  parts[0] = (parts[0] ?? 0) + remainder;
  return parts.map((p) => cents(sign * p));
}

export function sum(values: readonly Cents[]): Cents {
  return cents(values.reduce<number>((a, b) => a + b, 0));
}
