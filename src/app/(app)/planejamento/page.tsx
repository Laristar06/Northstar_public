import Link from "next/link";
import { LineChart, ProgressBar } from "@/components/charts/charts";
import { ActionForm, Submit } from "@/components/ui/action-form";
import { Money, brl } from "@/components/ui/money";
import ui from "@/components/ui/ui.module.css";
import { PageHeader } from "@/components/shell/page-header";
import { cycleOf, nextCycle } from "@/domain/dates/cycles";
import { formatShort, monthLabel, today } from "@/domain/dates/dates";
import { appContext } from "@/server/app-context";
import { listAccounts } from "@/server/finance/accounts";
import { listCycles } from "@/server/finance/cycles";
import { envelopeStatus } from "@/server/finance/envelopes";
import { categoriesTree, homeData, projectionData } from "@/server/finance/queries";
import { listRecurrences } from "@/server/finance/recurrences";
import { closeCycleAction, createEnvelopeAction, endRecurrenceAction, envelopeAmountAction, reopenCycleAction } from "../actions";
import { RecurrenceForm } from "./recurrence-form";

export const metadata = { title: "Planejamento · Northstar" };

const WEEKDAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

export default async function PlanningPage() {
  const ctx = await appContext();
  const [proj, recs, envs, accounts, tree, home, cycles] = await Promise.all([projectionData(ctx), listRecurrences(ctx), envelopeStatus(ctx), listAccounts(ctx), categoriesTree(ctx), homeData(ctx), listCycles(ctx)]);
  const t = today();
  const next = nextCycle(cycleOf(t));
  const active = accounts.filter((a) => !a.archived);
  const treeLite = tree.map((p) => ({ id: p.id, name: p.name, kind: p.kind, subs: p.subs.filter((s) => !s.archived).map((s) => ({ id: s.id, name: s.name })) }));
  const accountsLite = active.filter((a) => ["bank", "cash", "investment", "credit_card"].includes(a.subtype)).map((a) => ({ id: a.id, name: a.name, subtype: a.subtype }));

  return (
    <div className={ui.page}>
      <PageHeader title="Planejamento" subtitle={`Projeção até ${formatShort(proj.horizon)} (fim da última parcela, no mínimo 3 ciclos)`} />

      <section className={ui.card} aria-labelledby="proj-t">
        <h2 id="proj-t" className={ui.sectionTitle}>
          Saldo projetado no fim de cada ciclo
        </h2>
        <LineChart sky caption="Saldo projetado das contas correntes por ciclo" points={proj.cycles.map((c) => ({ label: monthLabel(c.cycle.start), value: c.endBalanceCents, estimate: c.estimate }))} />
        <table className={ui.table}>
          <thead>
            <tr>
              <th scope="col">Ciclo</th>
              <th scope="col" className={ui.right}>
                Entradas
              </th>
              <th scope="col" className={ui.right}>
                Saídas
              </th>
              <th scope="col" className={ui.right}>
                Saldo
              </th>
            </tr>
          </thead>
          <tbody>
            {proj.cycles.map((c) => (
              <tr key={c.cycle.start}>
                <td>
                  {monthLabel(c.cycle.start)}
                  {c.estimate && <span className={ui.muted}> · estimativa</span>}
                </td>
                <td className={`${ui.right} num`}>{brl(c.inflowsCents)}</td>
                <td className={`${ui.right} num`}>{brl(c.outflowsCents)}</td>
                <td className={`${ui.right} num ${c.endBalanceCents < 0 ? ui.critical : ""}`}>{brl(c.endBalanceCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className={ui.section} aria-labelledby="rec-t" id="recorrencias">
        <h2 id="rec-t" className={ui.sectionTitle}>
          Recorrências
        </h2>
        {recs.length === 0 ? (
          <p className={ui.small}>Cadastre salário, aluguel, água, energia, seu convênio, assinaturas…</p>
        ) : (
          <ul className={ui.list}>
            {recs.map((r) => (
              <li key={r.id} className={ui.item}>
                <div className={ui.itemMain}>
                  <span className={ui.itemTitle}>
                    {r.description}
                    {!r.active && <span className={ui.muted}> · encerrada</span>}
                  </span>
                  <span className={ui.itemMeta}>
                    {r.amountMode === "variable" ? "~" : ""}
                    {brl(r.amountCents)} · {r.frequency === "monthly" ? `todo dia ${r.day}` : `toda ${WEEKDAYS[r.weekday ?? 0]}`}
                    {r.endsOn ? ` · até ${formatShort(r.endsOn)}` : ""}
                  </span>
                </div>
                {r.active && (
                  <ActionForm action={endRecurrenceAction} className={ui.inline}>
                    <input type="hidden" name="recurrenceId" value={r.id} />
                    <Submit variant="ghost" pendingText="…">
                      Encerrar
                    </Submit>
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
        )}
        <details className={ui.details}>
          <summary>Nova recorrência</summary>
          <RecurrenceForm today={t} tree={treeLite} accounts={accountsLite} />
        </details>
      </section>

      <section className={ui.section} aria-labelledby="env-t" id="envelopes">
        <h2 id="env-t" className={ui.sectionTitle}>
          Envelopes
        </h2>
        {envs.map((e) => (
          <div key={e.id} className={ui.card}>
            <div className={ui.cardRow}>
              <span>
                {e.name} <span className={ui.muted}>· {e.categories.join(", ")}</span>
              </span>
              <Money value={e.remainingCents} tone="sign" />
            </div>
            <ProgressBar ratio={e.currentAmountCents ? e.spentThisCycleCents / e.currentAmountCents : 0} over={e.remainingCents < 0} label={`${e.name}: gasto no ciclo`} />
            <p className={ui.subtitle}>
              Gasto no ciclo {brl(e.spentThisCycleCents)} de {brl(e.currentAmountCents)} · a sobra acumula
            </p>
            <ActionForm action={envelopeAmountAction} className={ui.inline}>
              <input type="hidden" name="envelopeId" value={e.id} />
              <div className={ui.field}>
                <label className={ui.label} htmlFor={`ea-${e.id}`}>
                  Novo valor por ciclo
                </label>
                <input className={`${ui.input} num`} id={`ea-${e.id}`} name="amount" inputMode="decimal" required />
              </div>
              <div className={ui.field}>
                <label className={ui.label} htmlFor={`ef-${e.id}`}>
                  A partir do ciclo
                </label>
                <input className={ui.input} id={`ef-${e.id}`} name="fromCycleStart" type="date" defaultValue={next.start} />
              </div>
              <Submit variant="button">Alterar</Submit>
            </ActionForm>
          </div>
        ))}
        <details className={ui.details}>
          <summary>Novo envelope</summary>
          <ActionForm action={createEnvelopeAction} resetOnSuccess>
            <div className={ui.inline}>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="env-name">
                  Nome
                </label>
                <input className={ui.input} id="env-name" name="name" required maxLength={60} placeholder="Alimentação" />
              </div>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="env-amount">
                  Valor por ciclo
                </label>
                <input className={`${ui.input} num`} id="env-amount" name="amount" inputMode="decimal" required />
              </div>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="env-acc">
                  Conta de referência
                </label>
                <select className={ui.select} id="env-acc" name="accountId">
                  {active
                    .filter((a) => a.subtype === "bank")
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </select>
              </div>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="env-start">
                  Começa no ciclo de
                </label>
                <input className={ui.input} id="env-start" name="startedOn" type="date" defaultValue={cycleOf(t).start} />
              </div>
            </div>
            <fieldset className={ui.fieldset}>
              <legend className={ui.legend}>Categorias vinculadas</legend>
              {tree
                .filter((p) => p.kind === "expense")
                .map((p) => (
                  <div key={p.id}>
                    <span className={ui.small}>{p.name}</span>
                    <div className={ui.actions}>
                      {p.subs.map((s) => (
                        <label key={s.id} className={ui.check}>
                          <input type="checkbox" name="categoryIds" value={s.id} /> {s.name}
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
            </fieldset>
            <Submit>Criar envelope</Submit>
          </ActionForm>
        </details>
      </section>

      <section className={ui.card} aria-labelledby="res-t" id="reserva">
        <h2 id="res-t" className={ui.sectionTitle}>
          Reserva de emergência
        </h2>
        {home.reserve.progressMonths === null ? (
          <p className={ui.small}>O custo essencial é calculado com os ciclos fechados. Feche o primeiro ciclo para ver a meta.</p>
        ) : (
          <>
            <p className={ui.big}>
              {home.reserve.progressMonths.toLocaleString("pt-BR")} <span className={ui.small}>de {home.reserve.months} meses</span>
            </p>
            {home.reserve.ratio !== null && <ProgressBar ratio={home.reserve.ratio} label="Progresso da reserva" />}
            <p className={ui.subtitle}>
              Reserva {brl(home.reserve.reservaCents)} · meta {brl(home.reserve.targetCents)} · custo essencial {brl(home.reserve.costCents)}/mês{home.reserve.estimate ? " (estimativa: menos de 3 ciclos fechados)" : ""}
            </p>
          </>
        )}
        <Link href="/configuracoes#preferencias" className={ui.small}>
          Ajustar quantos meses
        </Link>
      </section>

      <section className={ui.section} aria-labelledby="cic-t">
        <h2 id="cic-t" className={ui.sectionTitle}>
          Ciclos
        </h2>
        <ul className={ui.list}>
          {[...cycles].reverse().map((c) => (
            <li key={c.id} className={ui.item}>
              <span>
                {formatShort(c.startDate)} → {formatShort(c.endDate)} <span className={c.status === "closed" ? ui.badge : ui.badgeWarning}>{c.status === "closed" ? "fechado" : "aberto"}</span>
              </span>
              {c.status === "open" ? (
                c.endDate < t && (
                  <ActionForm action={closeCycleAction} className={ui.inline}>
                    <input type="hidden" name="cycleId" value={c.id} />
                    <Submit variant="button" pendingText="…">
                      Fechar
                    </Submit>
                  </ActionForm>
                )
              ) : (
                <ActionForm action={reopenCycleAction} className={ui.inline}>
                  <input type="hidden" name="cycleId" value={c.id} />
                  <label className={ui.srOnly} htmlFor={`why-${c.id}`}>
                    Motivo para reabrir
                  </label>
                  <input className={ui.input} id={`why-${c.id}`} name="reason" placeholder="motivo" required minLength={3} maxLength={200} />
                  <Submit variant="button" pendingText="…">
                    Reabrir
                  </Submit>
                </ActionForm>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
