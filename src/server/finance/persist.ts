import { entry, posting } from "@/infra/db/schema";
import { assertBalanced, type EntryDraft } from "@/domain/ledger/entries";
import type { LocalDate } from "@/domain/dates/dates";
import type { Q } from "./ctx";

export type EntryMeta = {
  date: LocalDate;
  cycleId: string;
  description: string;
  notes?: string | null;
  status?: "planned" | "confirmed" | "discarded";
  source?: "manual" | "import" | "generated";
  recurrenceId?: string | null;
  recurrenceDate?: LocalDate | null;
  installmentPlanId?: string | null;
  installmentNumber?: number | null;
  refundOfEntryId?: string | null;
  isSalary?: boolean;
};

/** Grava um evento e seus lançamentos (o banco confere Σ = 0 no commit). */
export async function insertEntry(q: Q, ownerId: string, meta: EntryMeta, draft: EntryDraft): Promise<string> {
  assertBalanced(draft.postings);
  const [row] = await q
    .insert(entry)
    .values({
      ownerId,
      date: meta.date,
      cycleId: meta.cycleId,
      kind: draft.kind,
      description: meta.description,
      notes: meta.notes ?? null,
      status: meta.status ?? "confirmed",
      source: meta.source ?? "manual",
      recurrenceId: meta.recurrenceId ?? null,
      recurrenceDate: meta.recurrenceDate ?? null,
      installmentPlanId: meta.installmentPlanId ?? null,
      installmentNumber: meta.installmentNumber ?? null,
      refundOfEntryId: meta.refundOfEntryId ?? null,
      isSalary: meta.isSalary ?? false,
    })
    .returning({ id: entry.id });
  await q.insert(posting).values(
    draft.postings.map((p) => ({
      ownerId,
      entryId: row!.id,
      ledgerAccountId: p.accountId,
      amountCents: p.amountCents,
      invoiceId: p.invoiceId ?? null,
      settleMode: p.settleMode ?? null,
    })),
  );
  return row!.id;
}
