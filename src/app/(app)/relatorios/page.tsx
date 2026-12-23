import Link from "next/link";
import { HBars, LineChart, PairBars } from "@/components/charts/charts";
import { brl } from "@/components/ui/money";
import ui from "@/components/ui/ui.module.css";
import { cycleFromParam, PageHeader } from "@/components/shell/page-header";
import { addDays, addMonths, firstOfMonth, monthLabel, today } from "@/domain/dates/dates";
import { cycleKey } from "@/domain/dates/cycles";
import { appContext } from "@/server/app-context";
import { cycleSeries, netWorthSeries, spendingByCategory } from "@/server/finance/queries";

export const metadata = { title: "Relatórios · Northstar" };

/** Relatórios: para onde vai o dinheiro (sua parte, por competência), comparação, fluxo e patrimônio. */
export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ ciclo?: string; por?: string; mes?: string }> }) {
  const sp = await searchParams;
  const ctx = await appContext();
  const t = today();
  const byMonth = sp.por === "mes";
  const cycle = cycleFromParam(sp.ciclo, t);
  const month = sp.mes && /^\d{4}-\d{2}$/.test(sp.mes) ? `${sp.mes}-01` : firstOfMonth(t);
  const range = byMonth ? { from: month, to: addDays(addMonths(month, 1), -1), by: "month" as const } : { from: cycle.start, to: cycle.start, by: "cycle" as const };
  const [spending, series, worth] = await Promise.all([spendingByCategory(ctx, range), cycleSeries(ctx, 6), netWorthSeries(ctx, 6)]);
  const toggle = byMonth ? `/relatorios?ciclo=${cycleKey(cycle)}` : `/relatorios?por=mes&mes=${month.slice(0, 7)}`;

  return (
    <div className={ui.page}>
      <PageHeader
        title="Relatórios"
        subtitle={byMonth ? `Mês do calendário: ${monthLabel(month)}` : undefined}
        cycle={byMonth ? undefined : cycle}
        basePath="/relatorios"
        actions={
          <>
            {byMonth && (
              <>
                <Link className={ui.ghost} href={`/relatorios?por=mes&mes=${addMonths(month, -1).slice(0, 7)}`} aria-label="Mês anterior">
                  ‹
                </Link>
                <Link className={ui.ghost} href={`/relatorios?por=mes&mes=${addMonths(month, 1).slice(0, 7)}`} aria-label="Próximo mês">
                  ›
                </Link>
              </>
            )}
            <Link className={ui.button} href={toggle}>
              {byMonth ? "Ver por ciclo" : "Ver por mês do calendário"}
            </Link>
          </>
        }
      />

      <section className={ui.card} aria-labelledby="onde">
        <div className={ui.cardRow}>
          <h2 id="onde" className={ui.sectionTitle}>
            Para onde vai o dinheiro
          </h2>
          <span className={`${ui.big} num`}>{brl(spending.total)}</span>
        </div>
        <p className={ui.subtitle}>Só a sua parte, por competência. Transferências, faturas, acertos e dinheiro do familiar não entram.</p>
        {spending.groups.length === 0 ? (
          <p className={ui.small}>Sem despesas neste período.</p>
        ) : (
          <>
            <HBars caption="Gasto por categoria" items={spending.groups.map((g) => ({ label: g.name, value: g.cents }))} />
            {spending.groups.map((g) => (
              <details key={g.id} className={ui.details}>
                <summary>
                  {g.name} · {brl(g.cents)}
                </summary>
                <ul className={ui.list}>
                  {g.subs.map((s) => (
                    <li key={s.id} className={ui.item}>
                      <span>
                        {s.name}
                        {s.essential && <span className={ui.muted}> · essencial</span>}
                        {s.refundsCents > 0 && <span className={ui.positive}> · estornos {brl(s.refundsCents)}</span>}
                      </span>
                      <span className={`num ${s.cents < 0 ? ui.positive : ""}`}>{brl(s.cents)}</span>
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </>
        )}
      </section>

      <section className={ui.card} aria-labelledby="comp">
        <h2 id="comp" className={ui.sectionTitle}>
          Comparação entre ciclos
        </h2>
        <PairBars caption="Gastos e receitas por ciclo" names={["Gastos", "Receitas"]} rows={series.map((s) => ({ label: monthLabel(s.cycle.start), a: s.expenseCents, b: s.incomeCents }))} />
      </section>

      <section className={ui.card} aria-labelledby="fluxo">
        <h2 id="fluxo" className={ui.sectionTitle}>
          Fluxo de caixa
        </h2>
        <table className={ui.table}>
          <thead>
            <tr>
              <th scope="col">Ciclo</th>
              <th scope="col" className={ui.right}>
                Receitas
              </th>
              <th scope="col" className={ui.right}>
                Gastos
              </th>
              <th scope="col" className={ui.right}>
                Resultado
              </th>
            </tr>
          </thead>
          <tbody>
            {series.map((s) => (
              <tr key={s.cycle.start}>
                <td>{monthLabel(s.cycle.start)}</td>
                <td className={`${ui.right} num`}>{brl(s.incomeCents)}</td>
                <td className={`${ui.right} num`}>{brl(s.expenseCents)}</td>
                <td className={`${ui.right} num ${s.incomeCents - s.expenseCents < 0 ? ui.critical : ui.positive}`}>{brl(s.incomeCents - s.expenseCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className={ui.card} aria-labelledby="patri">
        <h2 id="patri" className={ui.sectionTitle}>
          Evolução do patrimônio
        </h2>
        <p className={ui.subtitle}>Contas + Reserva − cartões, no fim de cada ciclo.</p>
        <LineChart caption="Patrimônio no fim de cada ciclo" points={worth.map((w) => ({ label: monthLabel(w.label), value: w.cents }))} />
      </section>
    </div>
  );
}
