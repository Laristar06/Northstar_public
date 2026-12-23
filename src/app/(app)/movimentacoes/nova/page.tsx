import ui from "@/components/ui/ui.module.css";
import { PageHeader } from "@/components/shell/page-header";
import { formatShort, today } from "@/domain/dates/dates";
import { appContext } from "@/server/app-context";
import { listAccounts } from "@/server/finance/accounts";
import { settingsOf } from "@/server/finance/ctx";
import { openInvoices } from "@/server/finance/invoices";
import { categoriesTree } from "@/server/finance/queries";
import { EntryForm } from "./entry-form";

export const metadata = { title: "Novo lançamento · Northstar" };

export default async function NewEntryPage({ searchParams }: { searchParams: Promise<{ tipo?: string }> }) {
  const sp = await searchParams;
  const ctx = await appContext();
  const [accounts, tree, invoices, settings] = await Promise.all([listAccounts(ctx), categoriesTree(ctx), openInvoices(ctx.db, ctx.ownerId), settingsOf(ctx.db, ctx.ownerId)]);
  const active = accounts.filter((a) => !a.archived);
  const partner = active.find((a) => a.subtype === "person_balance");
  return (
    <div className={ui.page}>
      <PageHeader title="Novo lançamento" subtitle="Atalho no computador: N" />
      <EntryForm
        initialType={sp.tipo}
        today={today()}
        partnerName={partner?.name.replace(/^Acerto com /, "") ?? "Parceiro"}
        relativeIncomeCents={settings?.relativeIncomeCents ?? 0}
        accounts={active.filter((a) => ["bank", "cash", "investment", "credit_card"].includes(a.subtype)).map((a) => ({ id: a.id, name: a.name, subtype: a.subtype }))}
        invoices={invoices.map((i) => ({ id: i.id, label: `${accounts.find((a) => a.id === i.cardAccountId)?.name ?? "Cartão"} · vence ${formatShort(i.dueDate)}`, outstandingCents: i.outstandingCents }))}
        tree={tree.map((p) => ({ id: p.id, name: p.name, kind: p.kind, subs: p.subs.filter((s) => !s.archived).map((s) => ({ id: s.id, name: s.name })) }))}
      />
    </div>
  );
}
