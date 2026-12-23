import { ActionForm, Submit } from "@/components/ui/action-form";
import { Money, brl } from "@/components/ui/money";
import ui from "@/components/ui/ui.module.css";
import { PageHeader } from "@/components/shell/page-header";
import { formatShort, today } from "@/domain/dates/dates";
import { appContext } from "@/server/app-context";
import { listAccounts } from "@/server/finance/accounts";
import { relativeSummary, partnerView } from "@/server/finance/people";
import { createEntryAction, releaseSurplusAction, settlePartnerAction } from "../actions";

export const metadata = { title: "Pessoas · Northstar" };

const KIND: Record<string, string> = { third_party_in: "Entrada", third_party_out: "Pagamento", surplus_release: "Sobra liberada", adjustment: "Ajuste" };

export default async function PeoplePage() {
  const ctx = await appContext();
  const [relative, partner, accounts] = await Promise.all([relativeSummary(ctx), partnerView(ctx), listAccounts(ctx)]);
  const banks = accounts.filter((a) => a.subtype === "bank" && !a.archived);
  const t = today();

  return (
    <div className={ui.page}>
      <PageHeader title="Pessoas" />

      <section className={ui.card} aria-labelledby="familiar" id="familiar">
        <div className={ui.cardRow}>
          <h2 id="familiar" className={ui.sectionTitle}>
            Caixa do {relative.name.toLowerCase() === "familiar" ? "familiar" : relative.name}
          </h2>
          <Money value={relative.balanceCents} className={ui.big} />
        </div>
        <p className={ui.small}>Dinheiro dele em suas mãos. A sobra do dia vira receita “Ajuda familiar” automaticamente à meia-noite.</p>
        <div className={ui.actions}>
          {relative.balanceCents > 0 && (
            <ActionForm action={releaseSurplusAction} className={ui.inline}>
              <Submit variant="primary" pendingText="Liberando…">
                Liberar sobra agora
              </Submit>
            </ActionForm>
          )}
        </div>
        {relative.history.length > 0 && (
          <ul className={ui.list}>
            {relative.history.slice(0, 15).map((m) => (
              <li key={`${m.entryId}`} className={ui.item}>
                <div className={ui.itemMain}>
                  <span className={ui.itemTitle}>{m.description}</span>
                  <span className={ui.itemMeta}>
                    {formatShort(m.date)} · {KIND[m.kind] ?? m.kind}
                  </span>
                </div>
                <Money value={m.amountCents} />
              </li>
            ))}
          </ul>
        )}
        <details className={ui.details}>
          <summary>Devolver ao caixa um valor liberado por engano</summary>
          <ActionForm action={createEntryAction} className={ui.inline} resetOnSuccess>
            <input type="hidden" name="type" value="relative_return" />
            <div className={ui.field}>
              <label className={ui.label} htmlFor="fr-amount">
                Valor
              </label>
              <input className={`${ui.input} num`} id="fr-amount" name="amount" inputMode="decimal" required />
            </div>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="fr-date">
                Data
              </label>
              <input className={ui.input} id="fr-date" name="date" type="date" defaultValue={t} required />
            </div>
            <Submit variant="button">Devolver</Submit>
          </ActionForm>
        </details>
      </section>

      <section className={ui.card} aria-labelledby="parceiro">
        <div className={ui.cardRow}>
          <h2 id="parceiro" className={ui.sectionTitle}>
            {partner.name}
          </h2>
          <span className={ui.small}>{partner.balanceCents === 0 ? "tudo acertado" : partner.balanceCents > 0 ? <>te deve <Money value={partner.balanceCents} /></> : <>você deve <Money value={-partner.balanceCents} /></>}</span>
        </div>

        <h3 className={ui.sectionTitle}>Item a item</h3>
        {partner.pendingItems.length === 0 ? (
          <p className={ui.small}>Nenhum item pendente.</p>
        ) : (
          <ActionForm action={settlePartnerAction}>
            <ul className={ui.list}>
              {partner.pendingItems.map((i) => (
                <li key={i.id} className={ui.item}>
                  <label className={ui.check}>
                    <input type="checkbox" name="postingIds" value={i.id} defaultChecked />
                    {i.description} · {formatShort(i.date)}
                  </label>
                  <span className={ui.small}>{i.amountCents > 0 ? `te deve ${brl(i.amountCents)}` : `você deve ${brl(-i.amountCents)}`}</span>
                </li>
              ))}
            </ul>
            <SettleFields banks={banks} today={t} />
            <Submit>Registrar acerto dos itens marcados</Submit>
          </ActionForm>
        )}

        <h3 className={ui.sectionTitle}>Compensação do ciclo</h3>
        <p className={ui.small}>
          Pets, casa e parcelas: {partner.cycleNetCents === 0 ? "nada a compensar neste ciclo." : partner.cycleNetCents > 0 ? <>{partner.name} te deve <Money value={partner.cycleNetCents} /> (valor líquido).</> : <>você deve <Money value={-partner.cycleNetCents} /> a {partner.name} (valor líquido).</>}
        </p>
        {partner.cycleNetCents !== 0 && (
          <ActionForm action={settlePartnerAction}>
            <input type="hidden" name="cycleStart" value={partner.cycle.start} />
            <SettleFields banks={banks} today={t} />
            <Submit>Registrar acerto do ciclo</Submit>
          </ActionForm>
        )}

        {partner.upcoming.length > 0 && (
          <>
            <h3 className={ui.sectionTitle}>Parcelas compartilhadas por vir</h3>
            <ul className={ui.list}>
              {partner.upcoming.slice(0, 12).map((u) => (
                <li key={`${u.date}-${u.description}`} className={ui.item}>
                  <span>
                    {u.description} <span className={ui.muted}>· {formatShort(u.date)}</span>
                  </span>
                  <span className={ui.small}>{u.amountCents < 0 ? `você deve ${brl(-u.amountCents)}` : `te deve ${brl(u.amountCents)}`}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}

function SettleFields({ banks, today }: { banks: Array<{ id: string; name: string }>; today: string }) {
  return (
    <div className={ui.inline}>
      <div className={ui.field}>
        <label className={ui.label}>
          Conta
          <select className={ui.select} name="accountId">
            {banks.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className={ui.field}>
        <label className={ui.label}>
          Data
          <input className={ui.input} name="date" type="date" defaultValue={today} required />
        </label>
      </div>
    </div>
  );
}
