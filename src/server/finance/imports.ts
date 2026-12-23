import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { categorizationRule, entry, importBatch, importLine, ledgerAccount, posting } from "@/infra/db/schema";
import { fileHash, ImportError, parseStatement, type ImportFormat } from "@/domain/import/parse";
import { categorize, reconcile, suggestPattern, type Candidates, WINDOW_PLANNED_DAYS } from "@/domain/import/reconcile";
import { addDays, type LocalDate } from "@/domain/dates/dates";
import * as L from "@/domain/ledger/entries";
import { audit, ownAccount, UseCaseError, type Ctx, type Q } from "./ctx";
import { insertEntry } from "./persist";
import { confirmPlannedTx, createEntryTx, openCycle, ownEntry, rescale } from "./entries";
import { invoiceForDate, openInvoices } from "./invoices";
import { categoryByName, UNCLASSIFIED } from "./setup";

/**
 * Importação de extrato (RN-13).
 * Nada é decidido no escuro: ambíguos, estornos, diferenças > 20% e linhas sem categoria
 * vão para a fila de revisão.
 */
export const importInput = z.object({
  accountId: z.string().uuid(),
  format: z.enum(["ofx", "nubank_conta_csv", "nubank_cartao_csv"]),
});

export type ImportSummary = { batchId: string; total: number; duplicates: number; matched: number; created: number; review: number };

export async function importStatement(ctx: Ctx, raw: z.input<typeof importInput>, bytes: Uint8Array): Promise<ImportSummary> {
  const v = importInput.parse(raw);
  let parsed;
  try {
    parsed = parseStatement(v.format as ImportFormat, bytes);
  } catch (e) {
    throw new UseCaseError(e instanceof ImportError ? e.message : "Arquivo inválido");
  }
  const hash = fileHash(bytes);
  return ctx.db.transaction(async (tx) => {
    const acc = await ownAccount(tx, ctx.ownerId, v.accountId, ["bank", "credit_card", "investment"]);
    const [dup] = await tx.select({ id: importBatch.id }).from(importBatch).where(and(eq(importBatch.ownerId, ctx.ownerId), eq(importBatch.fileHash, hash)));
    if (dup) throw new UseCaseError("Este arquivo já foi importado", "CONFLICT");
    const [batch] = await tx.insert(importBatch).values({ ownerId: ctx.ownerId, sourceAccountId: acc.id, format: v.format, fileHash: hash }).returning({ id: importBatch.id });
    const summary: ImportSummary = { batchId: batch!.id, total: parsed.lines.length, duplicates: 0, matched: 0, created: 0, review: 0 };
    const rules = await tx.select().from(categorizationRule).where(eq(categorizationRule.ownerId, ctx.ownerId));
    const ruleList = rules.map((r) => ({ id: r.id, pattern: r.pattern, categoryId: r.categoryAccountId, priority: r.priority, active: r.active }));
    const unclassified = await categoryByName(tx, ctx.ownerId, "expense", UNCLASSIFIED);

    const invoiceCache: InvoiceCache = { list: null };
    for (const line of parsed.lines) {
      const exists = await tx
        .select({ id: importLine.id })
        .from(importLine)
        .where(and(eq(importLine.sourceAccountId, acc.id), line.externalId ? sql`(${importLine.lineHash} = ${line.lineHash} or ${importLine.externalId} = ${line.externalId})` : eq(importLine.lineHash, line.lineHash)));
      if (exists.length) {
        summary.duplicates++;
        continue;
      }
      // RN-06: a outra ponta pode ser uma linha já importada de outra conta própria (ainda em revisão)
      const leg = acc.subtype === "credit_card" ? null : await otherImportedLeg(tx, ctx.ownerId, acc.id, line.date, line.amountCents);
      if (leg === "ambiguous" || leg) {
        let entryId: string | null = null;
        let status: "matched" | "review" = "review";
        let reason = "Mais de uma transferência possível entre contas";
        if (leg && leg !== "ambiguous") {
          const out = line.amountCents < 0 ? acc.id : leg.sourceAccountId;
          const into = line.amountCents < 0 ? leg.sourceAccountId : acc.id;
          if (leg.entryId) await tx.update(entry).set({ deletedAt: new Date(), deletedReason: "virou transferência" }).where(eq(entry.id, leg.entryId));
          const [t] = await createEntryTx(tx, ctx.ownerId, { type: "transfer", date: line.amountCents < 0 ? line.date : leg.date, description: "Transferência entre contas", notes: null, amountCents: Math.abs(line.amountCents), fromId: out, toId: into }, { source: "import" });
          entryId = t!;
          status = "matched";
          reason = "Ponta de transferência entre contas próprias";
          await tx.update(importLine).set({ status: "matched", entryId, matchReason: reason }).where(eq(importLine.id, leg.id));
        }
        await tx.insert(importLine).values({ ownerId: ctx.ownerId, batchId: batch!.id, sourceAccountId: acc.id, externalId: line.externalId, lineHash: line.lineHash, date: line.date, amountCents: line.amountCents, rawDescription: line.description, status, entryId, matchReason: reason });
        if (status === "matched") summary.matched++;
        else summary.review++;
        continue;
      }
      const candidates = await candidatesFor(tx, ctx.ownerId, acc.id, acc.subtype, line.date, invoiceCache);
      const decision = reconcile({ accountId: acc.id, date: line.date, amountCents: line.amountCents, description: line.description }, candidates);
      let status: "matched" | "review" | "new" = "new";
      let entryId: string | null = null;
      let reason = decision.reason;
      let candidateIds: string[] = [];

      switch (decision.kind) {
        case "transfer":
        case "manual": {
          entryId = decision.entryId;
          await alignToBank(tx, entryId, acc.id, line.date, line.amountCents);
          status = "matched";
          break;
        }
        case "planned": {
          entryId = decision.entryId;
          await confirmPlannedTx(tx, ctx.ownerId, { entryId, date: line.date, amountCents: Math.abs(line.amountCents) });
          await tx.update(entry).set({ source: "import" }).where(eq(entry.id, entryId));
          status = "matched";
          break;
        }
        case "card_payment": {
          const [created] = await createEntryTx(tx, ctx.ownerId, { type: "card_payment", date: line.date, description: line.description, notes: null, amountCents: -line.amountCents, fromId: acc.id, invoiceId: decision.invoiceId }, { source: "import" });
          entryId = created!;
          status = "matched";
          invoiceCache.list = null;
          break;
        }
        case "review":
          status = "review";
          candidateIds = decision.entryIds;
          break;
        case "new": {
          const rule = line.amountCents < 0 ? categorize(line.description, ruleList) : null;
          entryId = await createFromLine(tx, ctx.ownerId, acc, line, rule?.categoryId ?? unclassified.id);
          if (!rule && line.amountCents < 0) {
            status = "review";
            reason = "Sem categoria: escolha uma";
          } else if (line.amountCents > 0) {
            status = "review";
            reason = acc.subtype === "credit_card" ? "Crédito no cartão: estorno ou pagamento?" : "Entrada: classifique (receita, transferência, familiar, acerto)";
          } else reason = `Categorizado pela regra "${rule!.pattern}"`;
          break;
        }
      }
      await tx.insert(importLine).values({
        ownerId: ctx.ownerId,
        batchId: batch!.id,
        sourceAccountId: acc.id,
        externalId: line.externalId,
        lineHash: line.lineHash,
        date: line.date,
        amountCents: line.amountCents,
        rawDescription: line.description,
        status: status === "new" ? "matched" : status,
        entryId,
        matchReason: reason,
        candidates: candidateIds.length ? candidateIds : null,
      });
      if (status === "review") summary.review++;
      else if (decision.kind === "new") summary.created++;
      else summary.matched++;
    }
    await tx.update(importBatch).set({ summary }).where(eq(importBatch.id, batch!.id));
    await audit(tx, ctx.ownerId, "import_batch", batch!.id, "import", null, summary);
    return summary;
  });
}

/** Casou: os dados do banco (data e valor) prevalecem; categoria e descrição ficam (RN-13.5). */
async function alignToBank(tx: Q, entryId: string, accountId: string, date: LocalDate, amountCents: number) {
  const [e] = await tx.select().from(entry).where(eq(entry.id, entryId));
  if (!e) return;
  if (e.date !== date) {
    const c = await openCycle(tx, e.ownerId, date, e.isSalary);
    await tx.update(entry).set({ date, cycleId: c.id, updatedAt: new Date() }).where(eq(entry.id, entryId));
  }
  const ps = await tx.select().from(posting).where(and(eq(posting.entryId, entryId), eq(posting.ledgerAccountId, accountId)));
  if (ps.length === 1 && ps[0]!.amountCents !== amountCents) await rescale(tx, entryId, Math.abs(amountCents));
}

/** Lançamento novo a partir de uma linha: despesa (saída) ou entrada a classificar. */
async function createFromLine(tx: Q, ownerId: string, acc: typeof ledgerAccount.$inferSelect, line: { date: LocalDate; amountCents: number; description: string }, categoryId: string) {
  const c = await openCycle(tx, ownerId, line.date);
  const meta = { date: line.date, cycleId: c.id, description: line.description, source: "import" as const };
  if (line.amountCents < 0) {
    const from: L.Source = acc.subtype === "credit_card" ? { accountId: acc.id, invoiceId: (await invoiceForDate(tx, ownerId, acc.id, line.date)).id } : { accountId: acc.id };
    return insertEntry(tx, ownerId, meta, L.purchase({ categoryId, from, totalCents: -line.amountCents }));
  }
  // entrada: fica como receita "Outras receitas" até a revisão reclassificar
  const income = await categoryByName(tx, ownerId, "income", "Outras receitas");
  if (acc.subtype === "credit_card") {
    const inv = await invoiceForDate(tx, ownerId, acc.id, line.date);
    return insertEntry(tx, ownerId, meta, L.adjustment([{ accountId: acc.id, amountCents: line.amountCents, invoiceId: inv.id }, { accountId: income.id, amountCents: -line.amountCents }]));
  }
  return insertEntry(tx, ownerId, meta, L.income({ accountId: acc.id, categoryId: income.id, amountCents: line.amountCents }));
}

/** Linha de OUTRA conta corrente própria, ainda em revisão, com o valor oposto e data próxima (±3 dias). */
async function otherImportedLeg(tx: Q, ownerId: string, accountId: string, date: LocalDate, amountCents: number) {
  const rows = await tx
    .select({ id: importLine.id, sourceAccountId: importLine.sourceAccountId, entryId: importLine.entryId, date: importLine.date })
    .from(importLine)
    .innerJoin(ledgerAccount, eq(ledgerAccount.id, importLine.sourceAccountId))
    .where(
      and(
        eq(importLine.ownerId, ownerId),
        ne(importLine.sourceAccountId, accountId),
        eq(importLine.status, "review"),
        eq(importLine.amountCents, -amountCents),
        inArray(ledgerAccount.subtype, ["bank", "investment", "cash"]),
        sql`${importLine.date} between ${addDays(date, -3)} and ${addDays(date, 3)}`,
      ),
    );
  if (rows.length > 1) return "ambiguous" as const;
  return rows[0] ?? null;
}

type InvoiceCache = { list: Awaited<ReturnType<typeof openInvoices>> | null };

async function candidatesFor(tx: Q, ownerId: string, accountId: string, subtype: string, date: LocalDate, cache: InvoiceCache = { list: null }): Promise<Candidates> {
  const from = addDays(date, -WINDOW_PLANNED_DAYS);
  const to = addDays(date, WINDOW_PLANNED_DAYS);
  const linked = tx.select({ id: importLine.entryId }).from(importLine).where(and(eq(importLine.sourceAccountId, accountId), sql`${importLine.entryId} is not null`));
  const rows = await tx
    .select({ entryId: entry.id, date: entry.date, kind: entry.kind, status: entry.status, source: entry.source, amountCents: posting.amountCents })
    .from(posting)
    .innerJoin(entry, eq(entry.id, posting.entryId))
    .where(
      and(
        eq(posting.ledgerAccountId, accountId),
        eq(entry.ownerId, ownerId),
        isNull(entry.deletedAt),
        ne(entry.status, "discarded"),
        sql`${entry.date} between ${from} and ${to}`,
        sql`${entry.id} not in (${linked})`,
      ),
    );
  const pick = (r: (typeof rows)[number]) => ({ entryId: r.entryId, accountId, date: r.date, amountCents: r.amountCents });
  return {
    transferLegs: rows.filter((r) => r.kind === "transfer" && r.status === "confirmed").map(pick),
    invoices: subtype === "bank" ? (cache.list ??= await openInvoices(tx, ownerId)).map((i) => ({ invoiceId: i.id, cardAccountId: i.cardAccountId, outstandingCents: i.outstandingCents, dueDate: i.dueDate })) : [],
    planned: rows.filter((r) => r.status === "planned").map(pick),
    manual: rows.filter((r) => r.status === "confirmed" && r.source === "manual" && r.kind !== "transfer").map(pick),
  };
}

export async function reviewQueue(ctx: Ctx) {
  const lines = await ctx.db
    .select({ line: importLine, account: ledgerAccount.name })
    .from(importLine)
    .innerJoin(ledgerAccount, eq(ledgerAccount.id, importLine.sourceAccountId))
    .where(and(eq(importLine.ownerId, ctx.ownerId), eq(importLine.status, "review")))
    .orderBy(desc(importLine.date));
  return lines.map((l) => ({ ...l.line, accountName: l.account }));
}

export async function reviewCount(ctx: Ctx): Promise<number> {
  const [row] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(importLine).where(and(eq(importLine.ownerId, ctx.ownerId), eq(importLine.status, "review")));
  return row?.n ?? 0;
}

export const resolveInput = z.discriminatedUnion("action", [
  /** Mantém o lançamento criado, com a categoria escolhida; opcionalmente cria regra. */
  z.object({ action: z.literal("categorize"), lineId: z.string().uuid(), categoryId: z.string().uuid(), createRule: z.boolean().default(false), pattern: z.string().trim().max(60).optional() }),
  /** Casa a linha com um lançamento existente (candidato). */
  z.object({ action: z.literal("link"), lineId: z.string().uuid(), entryId: z.string().uuid() }),
  /** Reclassifica a linha como outro tipo de movimentação (transferência, familiar, acerto, estorno…). */
  z.object({ action: z.literal("reclassify"), lineId: z.string().uuid(), as: z.enum(["income", "transfer", "relative_in", "relative_out", "settlement", "refund", "card_payment"]), categoryId: z.string().uuid().optional(), counterpartId: z.string().uuid().optional(), originalEntryId: z.string().uuid().optional(), invoiceId: z.string().uuid().optional(), isSalary: z.boolean().optional() }),
  /** Ignora a linha (ex.: informativa). */
  z.object({ action: z.literal("ignore"), lineId: z.string().uuid() }),
]);

export async function resolveReview(ctx: Ctx, raw: z.input<typeof resolveInput>) {
  const v = resolveInput.parse(raw);
  return ctx.db.transaction(async (tx) => {
    const [line] = await tx.select().from(importLine).where(and(eq(importLine.id, v.lineId), eq(importLine.ownerId, ctx.ownerId)));
    if (!line) throw new UseCaseError("Linha não encontrada", "NOT_FOUND");
    // só linhas na fila de revisão (auditoria nº 2): não reabre conciliações já feitas
    if (line.status !== "review") throw new UseCaseError("Esta linha já foi revisada", "CONFLICT");
    const dropCreated = async () => {
      if (line.entryId) {
        const e = await ownEntry(tx, ctx.ownerId, line.entryId);
        if (e.source === "import") await tx.update(entry).set({ deletedAt: new Date(), deletedReason: "revisão da importação" }).where(eq(entry.id, e.id));
      }
    };
    let entryId: string | null = line.entryId;
    switch (v.action) {
      case "categorize": {
        if (!line.entryId) throw new UseCaseError("Linha sem lançamento");
        const cat = await ownAccount(tx, ctx.ownerId, v.categoryId, ["category"]);
        const ps = await tx.select().from(posting).where(eq(posting.entryId, line.entryId));
        const accounts = await tx.select().from(ledgerAccount).where(inArray(ledgerAccount.id, ps.map((p) => p.ledgerAccountId)));
        const catPosting = ps.find((p) => accounts.find((a) => a.id === p.ledgerAccountId)?.kind === cat.kind && accounts.find((a) => a.id === p.ledgerAccountId)?.subtype === "category");
        if (!catPosting) throw new UseCaseError("Categoria incompatível com a movimentação");
        await tx.update(posting).set({ ledgerAccountId: cat.id }).where(eq(posting.id, catPosting.id));
        if (v.createRule) {
          const pattern = v.pattern?.trim() || suggestPattern(line.rawDescription);
          if (pattern) await tx.insert(categorizationRule).values({ ownerId: ctx.ownerId, pattern, categoryAccountId: cat.id });
        }
        break;
      }
      case "link": {
        const target = await ownEntry(tx, ctx.ownerId, v.entryId);
        const taken = await tx
          .select({ id: importLine.id })
          .from(importLine)
          .where(and(eq(importLine.entryId, target.id), eq(importLine.sourceAccountId, line.sourceAccountId), ne(importLine.id, line.id)));
        if (taken.length) throw new UseCaseError("Essa movimentação já está vinculada a outra linha deste extrato", "CONFLICT");
        await dropCreated();
        if (target.status === "planned") await confirmPlannedTx(tx, ctx.ownerId, { entryId: target.id, date: line.date, amountCents: Math.abs(line.amountCents) });
        else await alignToBank(tx, target.id, line.sourceAccountId, line.date, line.amountCents);
        entryId = target.id;
        break;
      }
      case "reclassify": {
        await dropCreated();
        const amountCents = Math.abs(line.amountCents);
        const base = { date: line.date, description: line.rawDescription, notes: null, amountCents };
        const acc = line.sourceAccountId;
        let input: Parameters<typeof createEntryTx>[2];
        switch (v.as) {
          case "income":
            if (!v.categoryId) throw new UseCaseError("Escolha a categoria");
            input = { ...base, type: "income", categoryId: v.categoryId, accountId: acc, isSalary: v.isSalary ?? false };
            break;
          case "transfer":
            if (!v.counterpartId) throw new UseCaseError("Escolha a outra conta");
            input = line.amountCents > 0 ? { ...base, type: "transfer", fromId: v.counterpartId, toId: acc } : { ...base, type: "transfer", fromId: acc, toId: v.counterpartId };
            break;
          case "relative_in":
            input = { ...base, type: "relative_in", accountId: acc };
            break;
          case "relative_out":
            input = { ...base, type: "relative_out", accountId: acc };
            break;
          case "settlement":
            input = { ...base, type: "settlement", accountId: acc, direction: line.amountCents > 0 ? "receive" : "pay" };
            break;
          case "refund":
            if (!v.originalEntryId) throw new UseCaseError("Escolha a compra original");
            input = { ...base, type: "refund", originalEntryId: v.originalEntryId };
            break;
          case "card_payment":
            if (!v.invoiceId) throw new UseCaseError("Escolha a fatura");
            input = { ...base, type: "card_payment", fromId: acc, invoiceId: v.invoiceId };
            break;
        }
        const [created] = await createEntryTx(tx, ctx.ownerId, input, { source: "import" });
        entryId = created!;
        break;
      }
      case "ignore":
        await dropCreated();
        entryId = null;
        break;
    }
    await tx
      .update(importLine)
      .set({ status: v.action === "ignore" ? "ignored" : "matched", entryId, matchReason: `Revisado: ${v.action}` })
      .where(eq(importLine.id, line.id));
    await audit(tx, ctx.ownerId, "import_line", line.id, "resolve", line, v);
  });
}

export async function listBatches(ctx: Ctx) {
  return ctx.db
    .select({ id: importBatch.id, format: importBatch.format, importedAt: importBatch.importedAt, summary: importBatch.summary, account: ledgerAccount.name })
    .from(importBatch)
    .innerJoin(ledgerAccount, eq(ledgerAccount.id, importBatch.sourceAccountId))
    .where(eq(importBatch.ownerId, ctx.ownerId))
    .orderBy(desc(importBatch.importedAt))
    .limit(20);
}
