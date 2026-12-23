import { describe, expect, it } from "vitest";
import { ImportError, parseAmount, parseCsvRows, parseStatement } from "./parse";
import { categorize, reconcile, suggestPattern, type Candidates } from "./reconcile";

const enc = (s: string) => new TextEncoder().encode(s);

const OFX = `OFXHEADER:100
DATA:OFXSGML
CHARSET:1252

<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261120120000[-3:BRT]<TRNAMT>-45.00<FITID>A1<MEMO>MERCADO DIA
</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261120<TRNAMT>-45.00<FITID>A2<MEMO>MERCADO DIA
</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261110<TRNAMT>5000,00<FITID>A3<NAME>SALARIO
</STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>1234.56<DTASOF>20261125</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

describe("leitura de extratos (RN-13.1, RN-13.2)", () => {
  it("valores em formatos brasileiros e americanos", () => {
    expect(parseAmount("1.234,56")).toBe(123456);
    expect(parseAmount("-45.00")).toBe(-4500);
    expect(parseAmount("R$ 90,01")).toBe(9001);
    expect(parseAmount("(10,00)")).toBe(-1000);
    expect(() => parseAmount("12,345")).toThrow(ImportError);
  });
  it("OFX: linhas, identificador do banco e saldo", () => {
    const s = parseStatement("ofx", enc(OFX));
    expect(s.lines.map((l) => [l.date, l.amountCents, l.externalId])).toEqual([
      ["2026-11-20", -4500, "A1"],
      ["2026-11-20", -4500, "A2"],
      ["2026-11-10", 500000, "A3"],
    ]);
    // linhas idênticas recebem hashes diferentes pela posição
    expect(new Set(s.lines.map((l) => l.lineHash)).size).toBe(3);
    expect(s.balance).toEqual({ date: "2026-11-25", amountCents: 123456 });
  });
  it("CSV do Nubank (conta e cartão), com aspas e acentos", () => {
    const conta = parseStatement("nubank_conta_csv", enc('Data,Valor,Identificador,Descrição\n20/11/2026,-45.00,abc,"Compra no débito - Mercado, Centro"\n'));
    expect(conta.lines[0]).toMatchObject({ date: "2026-11-20", amountCents: -4500, externalId: "abc", description: "Compra no débito - Mercado, Centro" });
    const cartao = parseStatement("nubank_cartao_csv", enc("date,title,amount\n2026-11-20,Padaria,12.50\n2026-11-21,Pagamento recebido,-500.00\n"));
    expect(cartao.lines.map((l) => l.amountCents)).toEqual([-1250, 50000]);
    expect(parseCsvRows("a;b\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
  });
  it("recusa arquivos vazios, grandes ou inválidos", () => {
    expect(() => parseStatement("ofx", new Uint8Array())).toThrow(ImportError);
    expect(() => parseStatement("ofx", new Uint8Array(3 * 1024 * 1024))).toThrow(ImportError);
    expect(() => parseStatement("ofx", enc("<html>nada</html>"))).toThrow(ImportError);
    expect(() => parseStatement("nubank_conta_csv", enc("x,y\n1,2"))).toThrow(ImportError);
    expect(() => parseStatement("nubank_conta_csv", enc("Data,Valor,Identificador,Descrição\n31/02/2026,1.00,a,b"))).toThrow(ImportError);
  });
});

const none: Candidates = { transferLegs: [], invoices: [], planned: [], manual: [] };
const line = { accountId: "nubank", date: "2026-11-20", amountCents: -4500, description: "MERCADO DIA" };

describe("conciliação (RN-13.3 a RN-13.6)", () => {
  it("T3: a outra ponta da transferência vira a mesma movimentação", () => {
    const d = reconcile({ ...line, amountCents: 50000, description: "PIX RECEBIDO" }, { ...none, transferLegs: [{ entryId: "t1", accountId: "nubank", date: "2026-11-21", amountCents: 50000 }] });
    expect(d).toMatchObject({ kind: "transfer", entryId: "t1" });
  });
  it("T4: Pix de pagamento de fatura vira pagamento de fatura", () => {
    const d = reconcile({ ...line, amountCents: -98000, description: "PIX PAGAMENTO FATURA BANCO PRINCIPAL" }, { ...none, invoices: [{ invoiceId: "inv", cardAccountId: "cartao", outstandingCents: 98000, dueDate: "2026-12-15" }] });
    expect(d).toMatchObject({ kind: "card_payment", invoiceId: "inv" });
  });
  it("T10: lançamento manual de R$ 45 seguido da importação → uma movimentação só", () => {
    const d = reconcile(line, { ...none, manual: [{ entryId: "m1", accountId: "nubank", date: "2026-11-18", amountCents: -4500 }] });
    expect(d).toMatchObject({ kind: "manual", entryId: "m1" });
    expect(reconcile(line, { ...none, manual: [{ entryId: "m1", accountId: "nubank", date: "2026-11-15", amountCents: -4500 }] }).kind).toBe("new");
  });
  it("T8 na importação: previsto com diferença acima de 20% vai para a revisão; até 20% casa", () => {
    const planned = [{ entryId: "p1", accountId: "nubank", date: "2026-11-22", amountCents: -14500 }];
    expect(reconcile({ ...line, amountCents: -19000 }, { ...none, planned }).kind).toBe("review");
    expect(reconcile({ ...line, amountCents: -16000 }, { ...none, planned })).toMatchObject({ kind: "planned", entryId: "p1" });
  });
  it("ambíguo vai para a revisão; estorno também", () => {
    const manual = [
      { entryId: "m1", accountId: "nubank", date: "2026-11-19", amountCents: -4500 },
      { entryId: "m2", accountId: "nubank", date: "2026-11-21", amountCents: -4500 },
    ];
    expect(reconcile(line, { ...none, manual })).toMatchObject({ kind: "review", entryIds: ["m1", "m2"] });
    expect(reconcile({ ...line, amountCents: 30000, description: "ESTORNO LOJA X" }, none).kind).toBe("review");
    expect(reconcile(line, none).kind).toBe("new");
  });
  it("transferência tem prioridade sobre previsto (ordem da RN-13.3)", () => {
    const c: Candidates = {
      ...none,
      transferLegs: [{ entryId: "t1", accountId: "nubank", date: "2026-11-20", amountCents: -4500 }],
      planned: [{ entryId: "p1", accountId: "nubank", date: "2026-11-20", amountCents: -4500 }],
    };
    expect(reconcile(line, c).kind).toBe("transfer");
  });
});

describe("regras de categorização", () => {
  const rules = [
    { id: "r1", pattern: "uber", categoryId: "transporte", priority: 2, active: true },
    { id: "r2", pattern: "uber eats", categoryId: "delivery", priority: 1, active: true },
    { id: "r3", pattern: "mercado", categoryId: "mercado", priority: 3, active: false },
  ];
  it("prioridade, acentos e regras inativas", () => {
    expect(categorize("UBER *EATS PENDING", rules)?.categoryId).toBe("transporte");
    expect(categorize("Uber Eats São Paulo", rules)?.categoryId).toBe("delivery");
    expect(categorize("UBER TRIP", rules)?.categoryId).toBe("transporte");
    expect(categorize("Mercado Dia", rules)).toBeNull();
    expect(suggestPattern("PAG*Padaria Pão 12/11 #3")).toBe("pag padaria pao");
  });
});
