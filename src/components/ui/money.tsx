import { cents, formatBRL } from "@/domain/money/money";
import styles from "./ui.module.css";

export function brl(value: number): string {
  return formatBRL(cents(value));
}

/**
 * Valor em reais com numerais tabulares. `tone`:
 * - "sign": positivo em verde, negativo em coral (saldos, envelopes);
 * - "neutral": prata (padrão para despesas: gasto não é "erro").
 */
export function Money({ value, tone = "neutral", className }: { value: number; tone?: "sign" | "neutral" | "plain"; className?: string }) {
  const color = tone === "sign" ? (value < 0 ? styles.critical : value > 0 ? styles.positive : styles.neutral) : tone === "neutral" ? styles.neutral : "";
  return <span className={`num ${color} ${className ?? ""}`}>{brl(value)}</span>;
}
