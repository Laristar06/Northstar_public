import { createHash } from "node:crypto";
import { isLocalDate, type LocalDate } from "../dates/dates";
import { normalizeText } from "./text";

export { normalizeText };

/**
 * Leitura de extratos (RN-13).
 * Todas as linhas saem normalizadas com o SINAL DO LIVRO da conta importada:
 *  - conta corrente: + entrada, − saída;
 *  - cartão (dívida): − compra (a dívida aumenta), + pagamento ou crédito.
 * ⏳ Formatos CSV marcados como provisórios até a validação com arquivos reais (Fase 4, R1).
 */
export type ImportFormat = "ofx" | "nubank_conta_csv" | "nubank_cartao_csv";

export type ParsedLine = {
  date: LocalDate;
  amountCents: number;
  description: string;
  externalId: string | null;
  lineHash: string;
};

export type ParsedStatement = {
  format: ImportFormat;
  lines: ParsedLine[];
  /** Saldo informado pelo arquivo (OFX LEDGERBAL), quando houver. */
  balance: { date: LocalDate; amountCents: number } | null;
};

export class ImportError extends Error {}

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const MAX_LINES = 5000;

export function fileHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}


/** Decodifica bytes: OFX de alguns bancos vem em windows-1252. */
export function decodeBytes(bytes: Uint8Array): string {
  const head = new TextDecoder("latin1").decode(bytes.slice(0, 400));
  if (/CHARSET:\s*1252/i.test(head) || /ENCODING:\s*USASCII/i.test(head)) return new TextDecoder("windows-1252").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** "1.234,56", "-45.00", "1234" → centavos. */
export function parseAmount(raw: string): number {
  let s = raw.trim().replace(/\s/g, "").replace(/^R\$/i, "");
  if (!s) throw new ImportError("Valor vazio");
  let negative = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith("+")) s = s.slice(1);
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  let normalized: string;
  if (lastComma > lastDot) normalized = s.replace(/\./g, "").replace(",", ".");
  else normalized = s.replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) throw new ImportError(`Valor inválido: ${raw}`);
  const [int, frac = ""] = normalized.split(".");
  const value = Number(int) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(value)) throw new ImportError(`Valor fora do limite: ${raw}`);
  return negative ? -value : value;
}

function parseDate(raw: string): LocalDate {
  const s = raw.trim();
  let m = /^(\d{4})(\d{2})(\d{2})/.exec(s) ?? /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return checked(m[1]!, m[2]!, m[3]!, raw);
  m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  if (m) return checked(m[3]!, m[2]!, m[1]!, raw);
  throw new ImportError(`Data inválida: ${raw}`);
}

/** Recusa datas que "rolam" (31/02 → 03/03). */
function checked(year: string, month: string, day: string, raw: string): LocalDate {
  const date = `${year}-${month}-${day}`;
  if (!isLocalDate(date)) throw new ImportError(`Data inválida: ${raw}`);
  return date;
}

/** Hash da linha: data + valor + descrição + posição entre linhas idênticas (RN-13.2). */
export const MAX_DESCRIPTION = 300;

function withHashes(raw: Array<Omit<ParsedLine, "lineHash">>): ParsedLine[] {
  const seen = new Map<string, number>();
  // linhas informativas de valor zero (comuns em OFX) não são movimentações
  const lines = raw.filter((l) => l.amountCents !== 0).map((l) => ({ ...l, description: l.description.slice(0, MAX_DESCRIPTION) }));
  return lines.map((l) => {
    const base = `${l.date}|${l.amountCents}|${normalizeText(l.description)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { ...l, lineHash: createHash("sha256").update(`${base}|${n}`).digest("hex") };
  });
}

function tag(block: string, name: string): string | null {
  const re = new RegExp(`<${name}>([^<\\r\\n]*)`, "i");
  const m = re.exec(block);
  return m?.[1] != null ? m[1].trim() : null;
}

export function parseOfx(text: string): ParsedStatement {
  const blocks = text.split(/<STMTTRN>/i).slice(1);
  if (blocks.length > MAX_LINES) throw new ImportError("Arquivo com linhas demais");
  if (!/<OFX>/i.test(text)) throw new ImportError("Arquivo não parece OFX");
  const lines = blocks.map((raw) => {
    const block = raw.split(/<\/STMTTRN>/i)[0] ?? raw;
    const date = tag(block, "DTPOSTED");
    const amount = tag(block, "TRNAMT");
    if (!date || !amount) throw new ImportError("Transação OFX sem data ou valor");
    const description = [tag(block, "NAME"), tag(block, "MEMO")].filter(Boolean).join(" · ") || "(sem descrição)";
    return { date: parseDate(date), amountCents: parseAmount(amount), description, externalId: tag(block, "FITID") };
  });
  const ledger = /<LEDGERBAL>([\s\S]*?)(<\/LEDGERBAL>|<AVAILBAL>|$)/i.exec(text)?.[1] ?? null;
  const balAmt = ledger ? tag(ledger, "BALAMT") : null;
  const balDate = ledger ? tag(ledger, "DTASOF") : null;
  return {
    format: "ofx",
    lines: withHashes(lines),
    balance: balAmt && balDate ? { date: parseDate(balDate), amountCents: parseAmount(balAmt) } : null,
  };
}

/** CSV simples com aspas; separador detectado (vírgula ou ponto e vírgula). */
export function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^﻿/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
      field = "";
      if (rows.length > MAX_LINES + 1) throw new ImportError("Arquivo com linhas demais");
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

function columns(header: string[], wanted: Record<string, string[]>): Record<string, number> {
  const norm = header.map(normalizeText);
  const out: Record<string, number> = {};
  for (const [key, names] of Object.entries(wanted)) {
    const idx = norm.findIndex((h) => names.includes(h));
    if (idx < 0) throw new ImportError(`Coluna "${names[0]}" não encontrada`);
    out[key] = idx;
  }
  return out;
}

/** Nubank conta (provisório ⏳): Data,Valor,Identificador,Descrição — valor já com sinal. */
export function parseNubankAccountCsv(text: string): ParsedStatement {
  const [header, ...rows] = parseCsvRows(text);
  if (!header) throw new ImportError("Arquivo vazio");
  const c = columns(header, { date: ["data"], amount: ["valor"], id: ["identificador"], desc: ["descricao"] });
  const lines = rows.map((r) => ({
    date: parseDate(r[c.date!] ?? ""),
    amountCents: parseAmount(r[c.amount!] ?? ""),
    description: (r[c.desc!] ?? "").trim() || "(sem descrição)",
    externalId: (r[c.id!] ?? "").trim() || null,
  }));
  return { format: "nubank_conta_csv", lines: withHashes(lines), balance: null };
}

/** Nubank cartão (provisório ⏳): date,title,amount — compra positiva no arquivo, negativa no livro. */
export function parseNubankCardCsv(text: string): ParsedStatement {
  const [header, ...rows] = parseCsvRows(text);
  if (!header) throw new ImportError("Arquivo vazio");
  const c = columns(header, { date: ["date", "data"], title: ["title", "descricao"], amount: ["amount", "valor"] });
  const lines = rows.map((r) => ({
    date: parseDate(r[c.date!] ?? ""),
    amountCents: -parseAmount(r[c.amount!] ?? ""),
    description: (r[c.title!] ?? "").trim() || "(sem descrição)",
    externalId: null,
  }));
  return { format: "nubank_cartao_csv", lines: withHashes(lines), balance: null };
}

export function parseStatement(format: ImportFormat, bytes: Uint8Array): ParsedStatement {
  if (bytes.byteLength === 0) throw new ImportError("Arquivo vazio");
  if (bytes.byteLength > MAX_IMPORT_BYTES) throw new ImportError("Arquivo maior que 2 MB");
  const text = decodeBytes(bytes);
  if (format === "ofx") return parseOfx(text);
  if (format === "nubank_conta_csv") return parseNubankAccountCsv(text);
  return parseNubankCardCsv(text);
}
