import { brl } from "@/components/ui/money";
import ui from "@/components/ui/ui.module.css";
import styles from "./charts.module.css";

/**
 * Gráficos em SVG puro (sem dependência), seguindo o método de dataviz:
 * marcas finas, pontas arredondadas de 4 px ancoradas na linha de base, um eixo só,
 * legenda quando há 2 séries (máx. 2), dica ao passar o mouse (<title>) e tabela.
 */

export function ProgressBar({ ratio, label, over = false }: { ratio: number; label: string; over?: boolean }) {
  const w = Math.max(0, Math.min(1, ratio)) * 100;
  return (
    <svg className={styles.bar} viewBox="0 0 100 6" preserveAspectRatio="none" role="img" aria-label={label}>
      <rect className={styles.track} x={0} y={0} width={100} height={6} rx={3} />
      {w > 0 && <rect className={over ? styles.over : styles.single} x={0} y={0} width={w} height={6} rx={3} />}
    </svg>
  );
}

/** Barras horizontais, série única (para onde vai o dinheiro). */
export function HBars({ items, caption }: { items: Array<{ label: string; value: number; note?: string }>; caption: string }) {
  const max = Math.max(1, ...items.map((i) => Math.abs(i.value)));
  const row = 36;
  const labelW = 150;
  const width = 600;
  const barMax = width - labelW - 110;
  return (
    <figure className={ui.section}>
      <svg className={ui.svg} viewBox={`0 0 ${width} ${items.length * row}`} role="img" aria-label={caption}>
        {items.map((it, i) => {
          const w = Math.max(2, (Math.abs(it.value) / max) * barMax);
          const y = i * row;
          return (
            <g key={it.label}>
              <title>{`${it.label}: ${brl(it.value)}${it.note ? ` · ${it.note}` : ""}`}</title>
              <text className={styles.label} x={0} y={y + 22}>
                {it.label.length > 22 ? `${it.label.slice(0, 21)}…` : it.label}
              </text>
              <rect className={it.value < 0 ? styles.good : styles.single} x={labelW} y={y + 10} width={w} height={14} rx={4} />
              <text className={styles.value} x={labelW + w + 8} y={y + 22}>
                {brl(it.value)}
              </text>
            </g>
          );
        })}
      </svg>
      <DataTable caption={caption} head={["Categoria", "Valor"]} rows={items.map((i) => [i.label, brl(i.value)])} />
    </figure>
  );
}

/** Duas séries por ciclo (gastos × receitas): legenda + rótulos diretos no último grupo. */
export function PairBars({ rows, names, caption }: { rows: Array<{ label: string; a: number; b: number }>; names: [string, string]; caption: string }) {
  const max = Math.max(1, ...rows.flatMap((r) => [r.a, r.b]));
  const width = 600;
  const height = 200;
  const base = height - 24;
  const group = width / Math.max(rows.length, 1);
  const bw = Math.min(28, group / 3);
  const h = (v: number) => Math.max(1, (v / max) * (base - 24));
  return (
    <figure className={ui.section}>
      <div className={styles.legend} aria-hidden="true">
        <span>
          <span className={styles.swatch1} />
          {names[0]}
        </span>
        <span>
          <span className={styles.swatch2} />
          {names[1]}
        </span>
      </div>
      <svg className={ui.svg} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={caption}>
        <line className={styles.zero} x1={0} x2={width} y1={base} y2={base} />
        {rows.map((r, i) => {
          const cx = i * group + group / 2;
          const last = i === rows.length - 1;
          return (
            <g key={r.label}>
              <title>{`${r.label}: ${names[0]} ${brl(r.a)} · ${names[1]} ${brl(r.b)}`}</title>
              <rect className={styles.hit} x={i * group} y={0} width={group} height={base} />
              <rect className={styles.series1} x={cx - bw - 1} y={base - h(r.a)} width={bw} height={h(r.a)} rx={4} />
              <rect className={styles.series2} x={cx + 1} y={base - h(r.b)} width={bw} height={h(r.b)} rx={4} />
              <text className={styles.label} x={cx} y={height - 6} textAnchor="middle">
                {r.label}
              </text>
              {last && (
                <>
                  <text className={styles.value} x={cx - bw / 2} y={base - h(r.a) - 6} textAnchor="middle">
                    {names[0]}
                  </text>
                  <text className={styles.value} x={cx + bw / 2 + 1} y={base - h(r.b) - 6} textAnchor="middle">
                    {names[1]}
                  </text>
                </>
              )}
            </g>
          );
        })}
      </svg>
      <DataTable caption={caption} head={["Ciclo", names[0], names[1]]} rows={rows.map((r) => [r.label, brl(r.a), brl(r.b)])} />
    </figure>
  );
}

/** Linha de série única (saldo projetado, patrimônio). Pontos estimados com traço. */
export function LineChart({ points, caption, sky = false }: { points: Array<{ label: string; value: number; estimate?: boolean }>; caption: string; sky?: boolean }) {
  const width = 600;
  const height = 200;
  const pad = 28;
  const values = points.map((p) => p.value);
  const min = Math.min(0, ...values);
  const max = Math.max(1, ...values);
  const x = (i: number) => (points.length <= 1 ? width / 2 : pad + (i * (width - 2 * pad)) / (points.length - 1));
  const y = (v: number) => height - pad - ((v - min) / (max - min || 1)) * (height - 2 * pad);
  const firstEstimate = points.findIndex((p) => p.estimate);
  const solid = points.slice(0, firstEstimate < 0 ? points.length : firstEstimate);
  const dashed = firstEstimate < 0 ? [] : points.slice(Math.max(0, firstEstimate - 1));
  const path = (ps: typeof points, offset: number) => ps.map((p, i) => `${i ? "L" : "M"}${x(i + offset).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  return (
    <figure className={ui.section}>
      <svg className={ui.svg} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={caption}>
        {sky && [0.25, 0.5, 0.75].map((f) => <line key={f} className={styles.sky} x1={0} x2={width} y1={height * f} y2={height * f} />)}
        {min < 0 && <line className={styles.zero} x1={0} x2={width} y1={y(0)} y2={y(0)} />}
        <line className={styles.axis} x1={0} x2={width} y1={height - pad} y2={height - pad} />
        {solid.length > 1 && <path className={styles.line} d={path(solid, 0)} />}
        {dashed.length > 1 && <path className={styles.estimate} d={path(dashed, Math.max(0, firstEstimate - 1))} />}
        {points.map((p, i) => (
          <g key={p.label}>
            <title>{`${p.label}: ${brl(p.value)}${p.estimate ? " (estimativa)" : ""}`}</title>
            <circle className={styles.hit} cx={x(i)} cy={y(p.value)} r={14} />
            <circle className={styles.marker} cx={x(i)} cy={y(p.value)} r={4.5} />
            <text className={styles.label} x={x(i)} y={height - 8} textAnchor="middle">
              {p.label}
            </text>
          </g>
        ))}
        {points.length > 0 && (
          <text className={styles.value} x={x(points.length - 1)} y={y(points[points.length - 1]!.value) - 10} textAnchor="end">
            {brl(points[points.length - 1]!.value)}
          </text>
        )}
      </svg>
      <DataTable caption={caption} head={["Período", "Valor"]} rows={points.map((p) => [p.label + (p.estimate ? " (estimativa)" : ""), brl(p.value)])} />
    </figure>
  );
}

export function DataTable({ caption, head, rows }: { caption: string; head: string[]; rows: string[][] }) {
  return (
    <details className={ui.details}>
      <summary>Ver como tabela</summary>
      <table className={ui.table}>
        <caption className={ui.srOnly}>{caption}</caption>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={h} className={i ? ui.right : undefined} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.join("|")}>
              {r.map((c, i) => (
                <td key={i} className={i ? `${ui.right} num` : undefined}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
