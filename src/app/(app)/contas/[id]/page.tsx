import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, Submit } from "@/components/ui/action-form";
import { Money } from "@/components/ui/money";
import ui from "@/components/ui/ui.module.css";
import { PageHeader } from "@/components/shell/page-header";
import { formatLong, monthLabel } from "@/domain/dates/dates";
import { appContext } from "@/server/app-context";
import { listAccounts } from "@/server/finance/accounts";
import { listInvoices } from "@/server/finance/invoices";
import { payInvoiceAction, updateInvoiceAction } from "../../actions";

export const metadata = { title: "Faturas · Northstar" };

/** Cartão → faturas (abertas, fechadas, pagas), com fechamento estimado ou real. */
export default async function CardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const ctx = await appContext();
  const card = (await listAccounts(ctx)).find((a) => a.id === id && a.subtype === "credit_card");
  if (!card) notFound();
  const invoices = (await listInvoices(ctx, id)).reverse();
  return (
    <div className={ui.page}>
      <PageHeader title={card.name} subtitle="Faturas" actions={<Link className={ui.button} href="/contas">Voltar</Link>} />
      {invoices.length === 0 && <p className={ui.small}>Nenhuma compra neste cartão ainda.</p>}
      {invoices.map((inv) => (
        <section key={inv.id} className={ui.card} aria-label={`Fatura ${monthLabel(inv.referenceMonth)}`}>
          <div className={ui.cardRow}>
            <h2 className={ui.sectionTitle}>Fatura {monthLabel(inv.referenceMonth)}</h2>
            <span className={inv.outstandingCents > 0 ? ui.badgeWarning : ui.badge}>{inv.outstandingCents <= 0 ? "paga" : inv.status === "open" ? "aberta" : "fechada"}</span>
          </div>
          <div className={ui.cardRow}>
            <span className={ui.small}>Compras {inv.chargesCents ? <Money value={inv.chargesCents} /> : "—"}</span>
            <span>
              Em aberto <Money value={Math.max(inv.outstandingCents, 0)} className={ui.big} />
            </span>
          </div>
          {inv.outstandingCents < 0 && <p className={ui.small}>Saldo credor de <Money value={-inv.outstandingCents} /> passa para a fatura seguinte.</p>}
          <p className={ui.subtitle}>
            Fecha {formatLong(inv.closingDate)} {inv.closingDateActual ? "(real)" : "(estimado)"} · vence {formatLong(inv.dueDate)} · pagamento planejado {formatLong(inv.plannedPaymentDate)}
          </p>
          <div className={ui.actions}>
            <Link className={ui.ghost} href={`/movimentacoes?conta=${id}&q=`}>
              Ver compras
            </Link>
            {inv.outstandingCents > 0 && (
              <ActionForm action={payInvoiceAction} className={ui.inline}>
                <input type="hidden" name="invoiceId" value={inv.id} />
                <Submit variant="primary" pendingText="…">
                  Registrar pagamento
                </Submit>
              </ActionForm>
            )}
          </div>
          <details className={ui.details}>
            <summary>Ajustar datas (a fatura real prevalece)</summary>
            <ActionForm action={updateInvoiceAction} className={ui.inline}>
              <input type="hidden" name="invoiceId" value={inv.id} />
              <div className={ui.field}>
                <label className={ui.label} htmlFor={`cl-${inv.id}`}>
                  Fechamento real
                </label>
                <input className={ui.input} id={`cl-${inv.id}`} name="closingDateActual" type="date" defaultValue={inv.closingDateActual ?? ""} />
              </div>
              <div className={ui.field}>
                <label className={ui.label} htmlFor={`du-${inv.id}`}>
                  Vencimento
                </label>
                <input className={ui.input} id={`du-${inv.id}`} name="dueDate" type="date" defaultValue={inv.dueDate} />
              </div>
              <div className={ui.field}>
                <label className={ui.label} htmlFor={`pp-${inv.id}`}>
                  Pagamento planejado
                </label>
                <input className={ui.input} id={`pp-${inv.id}`} name="plannedPaymentDate" type="date" defaultValue={inv.plannedPaymentDate} />
              </div>
              <Submit variant="button">Salvar</Submit>
            </ActionForm>
          </details>
        </section>
      ))}
    </div>
  );
}
