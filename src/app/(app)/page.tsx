import Link from "next/link";
import { ProgressBar } from "@/components/charts/charts";
import { ActionForm, Submit } from "@/components/ui/action-form";
import { Money, brl } from "@/components/ui/money";
import ui from "@/components/ui/ui.module.css";
import { Star } from "@/components/star";
import { addDays, diffDays, formatShort } from "@/domain/dates/dates";
import { appContext } from "@/server/app-context";
import { listAccounts } from "@/server/finance/accounts";
import { homeData } from "@/server/finance/queries";
import { closeCycleAction, confirmPlannedAction, discardPlannedAction, payInvoiceAction } from "./actions";

export const metadata = { title: "Início · Northstar" };

/** Início: Livre para gastar como número principal. */
export default async function HomePage() {
  const ctx = await appContext();
  const accounts = await listAccounts(ctx);
  if (!accounts.some((a) => a.subtype === "bank")) return <Welcome />;
  const h = await homeData(ctx);
  const total = diffDays(h.cycle.start, h.cycle.end) + 1;
  const elapsed = diffDays(h.cycle.start, h.today) + 1;
  const free = h.free.freeCents;

  return (
    <div className={ui.page}>
      {h.closeReminder && (
        <section className={ui.banner} aria-labelledby="fechar-titulo">
          <h2 id="fechar-titulo" className={ui.sectionTitle}>
            Fechar ciclo anterior
          </h2>
          <p className={ui.small}>
            O ciclo {formatShort(h.closeReminder.start)} → {formatShort(h.closeReminder.end)} ainda está aberto.
            {h.closeReminder.suggested ? " Já passou do dia 20: hora de fechar." : " Feche até o dia 20, depois de importar as faturas."}
          </p>
          <div className={ui.actions}>
            <Link className={ui.button} href="/movimentacoes?aba=revisao">
              Ver revisão
            </Link>
            <ActionForm action={closeCycleAction} className={ui.inline}>
              <input type="hidden" name="cycleId" value={h.closeReminder.cycleId} />
              <Submit variant="primary" pendingText="Fechando…">
                Fechar ciclo
              </Submit>
            </ActionForm>
          </div>
        </section>
      )}

      {h.startCycle.length > 0 && (
        <section className={ui.banner} aria-labelledby="comecar-titulo">
          <h2 id="comecar-titulo" className={ui.sectionTitle}>
            Começar o ciclo
          </h2>
          <p className={ui.small}>Confirme cada item com um toque (ou ajuste o valor). A importação concilia depois.</p>
          <ul className={ui.list}>
            {h.startCycle.map((item) => (
              <li key={item.id} className={ui.item}>
                <div className={ui.itemMain}>
                  <span className={ui.itemTitle}>{item.description}</span>
                  <span className={ui.itemMeta}>{formatShort(item.date)}</span>
                </div>
                {item.type === "entry" ? (
                  <div className={ui.actions}>
                    <ActionForm action={confirmPlannedAction} className={ui.inline}>
                      <input type="hidden" name="entryId" value={item.id} />
                      <label className={ui.srOnly} htmlFor={`v-${item.id}`}>
                        Valor de {item.description}
                      </label>
                      <input id={`v-${item.id}`} className={`${ui.input} num`} name="amount" defaultValue={brl(item.amountCents).replace("R$ ", "")} inputMode="decimal" size={9} />
                      <Submit variant="primary" pendingText="…">
                        Confirmar
                      </Submit>
                    </ActionForm>
                    <ActionForm action={discardPlannedAction} className={ui.inline}>
                      <input type="hidden" name="entryId" value={item.id} />
                      <Submit variant="ghost" pendingText="…">
                        Descartar
                      </Submit>
                    </ActionForm>
                  </div>
                ) : (
                  <ActionForm action={payInvoiceAction} className={ui.inline}>
                    <input type="hidden" name="invoiceId" value={item.id} />
                    <Money value={item.amountCents} />
                    <Submit variant="primary" pendingText="…">
                      Pagar
                    </Submit>
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={ui.section} aria-labelledby="livre-titulo">
        <h1 id="livre-titulo" className={ui.sectionTitle}>
          Livre para gastar até {formatShort(addDays(h.cycle.end, 1))}
        </h1>
        <p className={`${ui.hero} num ${free < 0 ? ui.critical : ""}`}>{brl(free)}</p>
        <ProgressBar ratio={elapsed / total} label={`Dia ${elapsed} de ${total} do ciclo`} />
        <p className={ui.subtitle}>
          Dia {elapsed} de {total} do ciclo · {formatShort(h.cycle.start)} → {formatShort(h.cycle.end)}
        </p>
        <details className={ui.details}>
          <summary>Como esse número é calculado</summary>
          <table className={ui.table}>
            <tbody>
              <tr>
                <td>Saldo das contas correntes</td>
                <td className={`${ui.right} num`}>{brl(h.free.parts.bank)}</td>
              </tr>
              <tr>
                <td>− Restante dos envelopes</td>
                <td className={`${ui.right} num`}>{brl(h.free.parts.envelopes)}</td>
              </tr>
              <tr>
                <td>− Caixa do familiar (em trânsito)</td>
                <td className={`${ui.right} num`}>{brl(h.free.parts.thirdParty)}</td>
              </tr>
              <tr>
                <td>− Compromissos previstos e em atraso até o fim do ciclo</td>
                <td className={`${ui.right} num`}>{brl(h.free.parts.commitments)}</td>
              </tr>
              {h.free.parts.owedToOthers > 0 && (
                <tr>
                  <td>− O que você deve no acerto</td>
                  <td className={`${ui.right} num`}>{brl(h.free.parts.owedToOthers)}</td>
                </tr>
              )}
              {h.free.parts.earlySalary > 0 && (
                <tr>
                  <td>− Salário antecipado (é do próximo ciclo)</td>
                  <td className={`${ui.right} num`}>{brl(h.free.parts.earlySalary)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </details>
      </section>

      <div className={ui.grid2}>
        <section className={ui.card} aria-labelledby="fim-titulo">
          <h2 id="fim-titulo" className={ui.sectionTitle}>
            Saldo previsto no fim do ciclo
          </h2>
          <Money value={h.endOfCycleCents} tone="sign" className={ui.big} />
          <p className={ui.subtitle}>
            Comprometido no próximo ciclo: <Money value={h.ahead.nextCycleCents} /> · depois: <Money value={h.ahead.laterCents} />
          </p>
        </section>

        <section className={ui.card} aria-labelledby="env-titulo">
          <h2 id="env-titulo" className={ui.sectionTitle}>
            Envelopes
          </h2>
          {h.envelopes.length === 0 ? (
            <p className={ui.small}>
              Nenhum envelope. <Link href="/planejamento#envelopes">Criar</Link>
            </p>
          ) : (
            h.envelopes.map((e) => (
              <div key={e.id} className={ui.section}>
                <div className={ui.cardRow}>
                  <span>{e.name}</span>
                  <Money value={e.remainingCents} tone="sign" />
                </div>
                <ProgressBar ratio={e.currentAmountCents ? e.spentThisCycleCents / e.currentAmountCents : 0} over={e.remainingCents < 0} label={`${e.name}: restam ${brl(e.remainingCents)}`} />
              </div>
            ))
          )}
        </section>

        <section className={ui.card} aria-labelledby="venc-titulo">
          <h2 id="venc-titulo" className={ui.sectionTitle}>
            Próximos vencimentos
          </h2>
          {h.upcoming.length === 0 ? (
            <p className={ui.small}>Nada nas próximas 3 semanas.</p>
          ) : (
            <ul className={ui.list}>
              {h.upcoming.map((u) => (
                <li key={`${u.date}-${u.label}`} className={ui.item}>
                  <div className={ui.itemMain}>
                    <span className={ui.itemTitle}>{u.label}</span>
                    <span className={`${ui.itemMeta} ${u.date < h.today ? ui.warning : ""}`}>{u.date < h.today ? `em atraso · ${formatShort(u.date)}` : formatShort(u.date)}</span>
                  </div>
                  <Money value={-u.amountCents} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={ui.card} aria-labelledby="pessoas-titulo">
          <h2 id="pessoas-titulo" className={ui.sectionTitle}>
            Acerto e reserva
          </h2>
          <div className={ui.cardRow}>
            <Link href="/pessoas">Acerto com o parceiro</Link>
            <span className={ui.small}>
              {h.partner.balanceCents === 0 ? "zerado" : h.partner.balanceCents > 0 ? <>te deve <Money value={h.partner.balanceCents} /></> : <>você deve <Money value={-h.partner.balanceCents} /></>}
            </span>
          </div>
          {h.relativeCashCents > 0 && (
            <div className={ui.cardRow}>
              <Link href="/pessoas#familiar">Caixa do familiar</Link>
              <Money value={h.relativeCashCents} />
            </div>
          )}
          <div className={ui.cardRow}>
            <Link href="/planejamento#reserva">Reserva</Link>
            <span className={ui.small}>
              {h.reserve.progressMonths === null ? "sem histórico ainda" : `${h.reserve.progressMonths.toLocaleString("pt-BR")} de ${h.reserve.months} meses${h.reserve.estimate ? " (estimativa)" : ""}`}
            </span>
          </div>
          {h.reserve.ratio !== null && <ProgressBar ratio={h.reserve.ratio} label="Progresso da reserva" />}
        </section>
      </div>
    </div>
  );
}

/** Estado vazio com a constelação: primeiro passo é cadastrar as contas. */
function Welcome() {
  return (
    <div className={ui.page}>
      <div className={ui.empty}>
        <svg width="160" height="80" viewBox="0 0 160 80" aria-hidden="true">
          <polyline points="10,60 50,30 90,45 130,15 150,40" fill="none" stroke="#24334D" strokeWidth="1" />
          {[
            [10, 60],
            [50, 30],
            [90, 45],
            [130, 15],
            [150, 40],
          ].map(([x, y]) => (
            <circle key={`${x}`} cx={x} cy={y} r="2.5" fill="#C0C7D2" />
          ))}
        </svg>
        <Star size={28} />
        <h1 className={ui.title}>Bem-vinda ao Northstar</h1>
        <p>Comece cadastrando suas contas e cartões. Depois, as recorrências (salário, aluguel, convênio) e os envelopes.</p>
        <Link className={ui.primary} href="/contas">
          Cadastrar contas
        </Link>
      </div>
    </div>
  );
}
