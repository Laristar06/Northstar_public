import Link from "next/link";
import { ActionForm, Submit } from "@/components/ui/action-form";
import { Money, brl } from "@/components/ui/money";
import ui from "@/components/ui/ui.module.css";
import { PageHeader } from "@/components/shell/page-header";
import { formatShort, today } from "@/domain/dates/dates";
import { appContext } from "@/server/app-context";
import { listAccounts } from "@/server/finance/accounts";
import { reservaData } from "@/server/finance/queries";
import { createAccountAction, createCardAction, snapshotAction } from "../actions";

export const metadata = { title: "Contas · Northstar" };

const SUBTYPE: Record<string, string> = { bank: "Conta corrente", investment: "Investimento", cash: "Carteira", credit_card: "Cartão de crédito", third_party_cash: "Dinheiro de terceiro", person_balance: "Acerto" };

export default async function AccountsPage() {
  const ctx = await appContext();
  const [accounts, reserva] = await Promise.all([listAccounts(ctx), reservaData(ctx)]);
  const own = accounts.filter((a) => ["bank", "investment", "cash"].includes(a.subtype));
  const cards = accounts.filter((a) => a.subtype === "credit_card");
  const banks = accounts.filter((a) => a.subtype === "bank" && !a.archived);
  const t = today();

  return (
    <div className={ui.page}>
      <PageHeader title="Contas" />

      <section className={ui.section} aria-labelledby="ct">
        <h2 id="ct" className={ui.sectionTitle}>
          Contas
        </h2>
        {own.length === 0 && <p className={ui.small}>Cadastre suas contas com o saldo de hoje.</p>}
        {own.map((a) => (
          <div key={a.id} className={ui.card}>
            <div className={ui.cardRow}>
              <span>
                {a.name} <span className={ui.muted}>· {SUBTYPE[a.subtype]}</span>
                {a.archived && <span className={ui.badge}>arquivada</span>}
              </span>
              <Money value={a.balanceCents} tone="sign" className={ui.big} />
            </div>
            {a.lastSnapshot && (
              <p className={ui.subtitle}>
                Último saldo real conferido: {brl(a.lastSnapshot.balanceCents)} em {formatShort(a.lastSnapshot.date)}
              </p>
            )}
            <details className={ui.details}>
              <summary>Conferir saldo real{a.subtype === "investment" ? " (gera o rendimento)" : ""}</summary>
              <ActionForm action={snapshotAction} className={ui.inline}>
                <input type="hidden" name="accountId" value={a.id} />
                <div className={ui.field}>
                  <label className={ui.label} htmlFor={`sb-${a.id}`}>
                    Saldo no banco
                  </label>
                  <input className={`${ui.input} num`} id={`sb-${a.id}`} name="balance" inputMode="decimal" required />
                </div>
                <div className={ui.field}>
                  <label className={ui.label} htmlFor={`sd-${a.id}`}>
                    Em
                  </label>
                  <input className={ui.input} id={`sd-${a.id}`} name="date" type="date" defaultValue={t} required />
                </div>
                <Submit variant="button">Registrar</Submit>
              </ActionForm>
            </details>
          </div>
        ))}
        <details className={ui.details}>
          <summary>Nova conta</summary>
          <ActionForm action={createAccountAction} resetOnSuccess>
            <div className={ui.inline}>
              <Field id="a-name" label="Nome">
                <input className={ui.input} id="a-name" name="name" required maxLength={60} placeholder="Nubank" />
              </Field>
              <Field id="a-inst" label="Banco">
                <input className={ui.input} id="a-inst" name="institution" required maxLength={60} />
              </Field>
              <Field id="a-type" label="Tipo">
                <select className={ui.select} id="a-type" name="subtype">
                  <option value="bank">Conta corrente</option>
                  <option value="investment">Investimento (Reserva)</option>
                  <option value="cash">Carteira</option>
                </select>
              </Field>
            </div>
            <div className={ui.inline}>
              <Field id="a-open" label="Saldo hoje">
                <input className={`${ui.input} num`} id="a-open" name="opening" inputMode="decimal" placeholder="0,00" />
              </Field>
              <Field id="a-date" label="Data do saldo">
                <input className={ui.input} id="a-date" name="openingDate" type="date" defaultValue={t} required />
              </Field>
            </div>
            <label className={ui.check}>
              <input type="checkbox" name="holdsThirdParty" /> Recebe dinheiro do familiar
            </label>
            <Submit>Criar conta</Submit>
          </ActionForm>
        </details>
      </section>

      {reserva.length > 0 && (
        <section className={ui.card} aria-labelledby="cx">
          <h2 id="cx" className={ui.sectionTitle}>
            Reserva
          </h2>
          {reserva.map((c) => (
            <table key={c.id} className={ui.table}>
              <tbody>
                <tr>
                  <td>Saldo</td>
                  <td className={`${ui.right} num`}>{brl(c.balanceCents)}</td>
                </tr>
                <tr>
                  <td>Aportes − resgates</td>
                  <td className={`${ui.right} num`}>{brl(c.netContributionsCents)}</td>
                </tr>
                <tr>
                  <td>Rentabilidade acumulada</td>
                  <td className={`${ui.right} num ${c.yieldCents >= 0 ? ui.positive : ui.critical}`}>{brl(c.yieldCents)}</td>
                </tr>
              </tbody>
            </table>
          ))}
          <p className={ui.hint}>Aporte e resgate são transferências (Novo lançamento › Transferi). Informe o saldo real para registrar o rendimento.</p>
        </section>
      )}

      <section className={ui.section} aria-labelledby="cc">
        <h2 id="cc" className={ui.sectionTitle}>
          Cartões
        </h2>
        {cards.map((c) => (
          <Link key={c.id} href={`/contas/${c.id}`} className={ui.card}>
            <div className={ui.cardRow}>
              <span className={ui.itemTitle}>{c.name}</span>
              <span className={ui.small}>
                deve <Money value={c.balanceCents} />
              </span>
            </div>
            <span className={ui.hint}>Ver faturas ›</span>
          </Link>
        ))}
        {banks.length > 0 && (
          <details className={ui.details}>
            <summary>Novo cartão</summary>
            <ActionForm action={createCardAction} resetOnSuccess>
              <div className={ui.inline}>
                <Field id="c-name" label="Nome">
                  <input className={ui.input} id="c-name" name="name" required maxLength={60} placeholder="Cartão Principal" />
                </Field>
                <Field id="c-pay" label="Pago pela conta">
                  <select className={ui.select} id="c-pay" name="paymentAccountId">
                    {banks.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field id="c-due" label="Dia do vencimento">
                  <input className={`${ui.input} num`} id="c-due" name="dueDay" type="number" min={1} max={31} required />
                </Field>
              </div>
              <div className={ui.inline}>
                <Field id="c-off" label="Fecha quantos dias antes">
                  <input className={`${ui.input} num`} id="c-off" name="closingOffset" type="number" min={0} max={31} defaultValue={7} required />
                </Field>
                <Field id="c-unit" label="Contados em">
                  <select className={ui.select} id="c-unit" name="closingOffsetUnit">
                    <option value="business_days">Dias úteis</option>
                    <option value="calendar_days">Dias corridos</option>
                  </select>
                </Field>
                <Field id="c-adj" label="Vencimento em dia não útil">
                  <select className={ui.select} id="c-adj" name="dueAdjustment">
                    <option value="next">Vai para o dia útil seguinte</option>
                    <option value="previous">Vai para o dia útil anterior</option>
                    <option value="none">Mantém a data</option>
                  </select>
                </Field>
              </div>
              <div className={ui.inline}>
                <Field id="c-plan" label="Quando você paga">
                  <select className={ui.select} id="c-plan" name="plannedPaymentRule">
                    <option value="on_due">No vencimento</option>
                    <option value="on_payday">No dia do salário</option>
                    <option value="fixed_day">Num dia fixo</option>
                  </select>
                </Field>
                <Field id="c-fix" label="Dia fixo (se for o caso)">
                  <input className={`${ui.input} num`} id="c-fix" name="plannedPaymentDay" type="number" min={1} max={31} />
                </Field>
                <Field id="c-debt" label="Valor em aberto hoje">
                  <input className={`${ui.input} num`} id="c-debt" name="openingDebt" inputMode="decimal" placeholder="0,00" />
                </Field>
                <Field id="c-odate" label="Em">
                  <input className={ui.input} id="c-odate" name="openingDate" type="date" defaultValue={t} required />
                </Field>
              </div>
              <label className={ui.check}>
                <input type="checkbox" name="closingDayInCurrent" /> Compra feita no dia do fechamento ainda entra na fatura atual
              </label>
              <p className={ui.hint}>Padrão: compra no dia do fechamento já vai para a próxima fatura (cenário T2). Ajuste quando tivermos as faturas reais.</p>
              <Submit>Criar cartão</Submit>
            </ActionForm>
          </details>
        )}
      </section>
    </div>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className={ui.field}>
      <label className={ui.label} htmlFor={id}>
        {label}
      </label>
      {children}
    </div>
  );
}
