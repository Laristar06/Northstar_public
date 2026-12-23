import Link from "next/link";
import { cycleKey, cycleOf, nextCycle, previousCycle, type Cycle } from "@/domain/dates/cycles";
import { formatShort } from "@/domain/dates/dates";
import ui from "@/components/ui/ui.module.css";

/** Cabeçalho de página com o seletor global de ciclo: "Ciclo 10/11 → 09/12". */
export function PageHeader({ title, subtitle, cycle, basePath, query = {}, actions }: { title: string; subtitle?: string; cycle?: Cycle; basePath?: string; query?: Record<string, string | undefined>; actions?: React.ReactNode }) {
  const href = (c: Cycle) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v) params.set(k, v);
    params.set("ciclo", cycleKey(c));
    return `${basePath}?${params.toString()}`;
  };
  return (
    <header className={ui.header}>
      <div>
        <h1 className={ui.title}>{title}</h1>
        {subtitle && <p className={ui.subtitle}>{subtitle}</p>}
      </div>
      <div className={ui.actions}>
        {cycle && basePath && (
          <nav className={ui.actions} aria-label="Ciclo">
            <Link className={ui.ghost} href={href(previousCycle(cycle))} aria-label="Ciclo anterior">
              ‹
            </Link>
            <span className={`${ui.badge} num`}>
              Ciclo {formatShort(cycle.start)} → {formatShort(cycle.end)}
            </span>
            <Link className={ui.ghost} href={href(nextCycle(cycle))} aria-label="Próximo ciclo">
              ›
            </Link>
          </nav>
        )}
        {actions}
      </div>
    </header>
  );
}

/** Ciclo pedido na URL (?ciclo=AAAA-MM) ou o atual. */
export function cycleFromParam(param: string | undefined, today: string): Cycle {
  if (param && /^\d{4}-\d{2}$/.test(param)) return cycleOf(`${param}-10`);
  return cycleOf(today);
}
