import { eq } from "drizzle-orm";
import * as s from "@/infra/db/schema";
import type { Ctx } from "./ctx";

/**
 * Exportação manual dos dados: todas as tabelas de negócio da dona, em JSON.
 * Não inclui segredos de autenticação (senha, TOTP, códigos de recuperação, sessões).
 */
export async function exportData(ctx: Ctx) {
  const by = <T extends { ownerId: unknown }>(t: T) => eq(t.ownerId as never, ctx.ownerId);
  const q = ctx.db;
  const [settings, people, accounts, cycles, invoices, recurrences, plans, entries, postings, envelopes, batches, lines, rules, snapshots, holidays, audit] = await Promise.all([
    q.select().from(s.userSettings).where(by(s.userSettings)),
    q.select().from(s.person).where(by(s.person)),
    q.select().from(s.ledgerAccount).where(by(s.ledgerAccount)),
    q.select().from(s.cycle).where(by(s.cycle)),
    q.select().from(s.invoice).where(by(s.invoice)),
    q.select().from(s.recurrence).where(by(s.recurrence)),
    q.select().from(s.installmentPlan).where(by(s.installmentPlan)),
    q.select().from(s.entry).where(by(s.entry)),
    q.select().from(s.posting).where(by(s.posting)),
    q.select().from(s.envelope).where(by(s.envelope)),
    q.select().from(s.importBatch).where(by(s.importBatch)),
    q.select().from(s.importLine).where(by(s.importLine)),
    q.select().from(s.categorizationRule).where(by(s.categorizationRule)),
    q.select().from(s.balanceSnapshot).where(by(s.balanceSnapshot)),
    q.select().from(s.holiday).where(by(s.holiday)),
    q.select().from(s.auditLog).where(by(s.auditLog)),
  ]);
  const envIds = envelopes.map((e) => e.id);
  const envCats = envIds.length ? (await q.select().from(s.envelopeCategory)).filter((c) => envIds.includes(c.envelopeId)) : [];
  const envAmounts = envIds.length ? (await q.select().from(s.envelopeAmount)).filter((a) => envIds.includes(a.envelopeId)) : [];
  const cardIds = new Set(accounts.map((a) => a.id));
  const cards = (await q.select().from(s.cardDetail)).filter((c) => cardIds.has(c.ledgerAccountId));
  const banks = (await q.select().from(s.bankAccountDetail)).filter((c) => cardIds.has(c.ledgerAccountId));
  return {
    format: "northstar-export",
    version: 1,
    exportedAt: new Date().toISOString(),
    data: { settings, people, accounts, banks, cards, cycles, invoices, recurrences, plans, entries, postings, envelopes, envelopeCategories: envCats, envelopeAmounts: envAmounts, importBatches: batches, importLines: lines, rules, snapshots, holidays, audit },
  };
}
