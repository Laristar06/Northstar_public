import Link from "next/link";
import { Money, brl } from "@/components/ui/money";
import ui from "@/components/ui/ui.module.css";
import { cycleFromParam, PageHeader } from "@/components/shell/page-header";
import { cycleKey } from "@/domain/dates/cycles";
import { formatLong, formatShort, today } from "@/domain/dates/dates";
import { appContext } from "@/server/app-context";
import { listAccounts } from "@/server/finance/accounts";
import { reviewQueue } from "@/server/finance/imports";
import { openInvoices } from "@/server/finance/invoices";
import { categoriesTree, listEntries, type EntryRow } from "@/server/finance/queries";
import { SearchBox } from "./search-box";
import { ReviewLine } from "./review-line";

export const metadata = { title: "Movimentações · Northstar" };

const KIND: Record<string, string> = {
  purchase: "Despesa",
  income: "Receita",
  transfer: "Transferência",
  card_payment: "Pagamento de fatura",
  refund: "Estorno",
  third_party_in: "Entrada do familiar",
  third_party_out: "Pago com dinheiro do familiar",
  surplus_release: "Sobra do familiar",
  settlement: "Acerto",
  investment_yield: "Rendimento",
  opening_balance: "Saldo inicial",
  adjustment: "Ajuste",
};

type Search = { ciclo?: string; aba?: string; q?: string; conta?: string; categoria?: string; tipo?: string; status?: string; foco?: string };

export default async function EntriesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const ctx = await appContext();
  const cycle = cycleFromParam(sp.ciclo, today());
  const tab = sp.aba === "previstas" ? "planned" : sp.aba === "revisao" ? "review" : "all";
  const [accounts, tree, queue] = await Promise.all([listAccounts(ctx), categoriesTree(ctx), reviewQueue(ctx)]);
  const rows =
    tab === "review"
      ? []
      : await listEntries(ctx, {
          cycleStart: cycle.start,
          tab: tab === "planned" ? "planned" : "all",
          q: sp.q || undefined,
          accountId: sp.conta || undefined,
          categoryId: sp.categoria || undefined,
          kind: sp.tipo || undefined,
          status: (sp.status as "planned") || undefined,
        });
  const query = { aba: sp.aba, q: sp.q, conta: sp.conta, categoria: sp.categoria, tipo: sp.tipo, status: sp.status };
  const tabHref = (aba?: string) => `/movimentacoes?${new URLSearchParams({ ciclo: cycleKey(cycle), ...(aba ? { aba } : {}) }).toString()}`;
  const byDay = new Map<string, EntryRow[]>();
  for (const r of rows) byDay.set(r.date, [...(byDay.get(r.date) ?? []), r]);
  const owned = accounts.filter((a) => ["bank", "investment", "cash", "credit_card"].includes(a.subtype) && !a.archived);
  const invoices = tab === "review" ? await openInvoices(ctx.db, ctx.ownerId) : [];
  // compras recentes por conta, para vincular estornos (RN-08.8)
  const purchasesBy = new Map<string, Array<{ id: string; label: string }>>();
  if (tab === "review") {
    for (const accId of new Set(queue.filter((l) => l.amountCents > 0).map((l) => l.sourceAccountId))) {
      const list = await listEntries(ctx, { accountId: accId, kind: "purchase", status: "confirmed" });
      purchasesBy.set(accId, list.slice(0, 60).map((e) => ({ id: e.id, label: `${formatShort(e.date)} · ${e.description} · ${brl(e.amountCents)}` })));
    }
  }

  return (
    <div className={ui.page}>
      <PageHeader
        title="Movimentações"
        cycle={cycle}
        basePath="/movimentacoes"
        query={query}
        actions={
          <>
            <Link className={ui.button} href="/movimentacoes/importar">
              Importar extrato
            </Link>
            <Link className={ui.primary} href="/movimentacoes/nova">
              ✦ Novo
            </Link>
          </>
        }
      />
      <nav className={ui.tabs} aria-label="Abas">
        <Link className={tab === "all" ? ui.tabActive : ui.tab} href={tabHref()} aria-current={tab === "all" ? "page" : undefined}>
          Todas
        </Link>
        <Link className={tab === "planned" ? ui.tabActive : ui.tab} href={tabHref("previstas")} aria-current={tab === "planned" ? "page" : undefined}>
          Previstas
        </Link>
        <Link className={tab === "review" ? ui.tabActive : ui.tab} href={tabHref("revisao")} aria-current={tab === "review" ? "page" : undefined}>
          Revisão {queue.length > 0 && <span className={ui.badgeWarning}>{queue.length}</span>}
        </Link>
      </nav>

      {tab === "review" ? (
        queue.length === 0 ? (
          <div className={ui.empty}>
            <p>Nada para revisar. ✦</p>
          </div>
        ) : (
          <ul className={ui.list}>
            {queue.map((line) => (
              <ReviewLine
                key={line.id}
                line={{ id: line.id, date: line.date, amountCents: line.amountCents, description: line.rawDescription, reason: line.matchReason ?? "", accountName: line.accountName, candidates: (line.candidates as string[] | null) ?? [], sourceAccountId: line.sourceAccountId }}
                tree={tree.map((p) => ({ id: p.id, name: p.name, kind: p.kind, subs: p.subs.filter((s) => !s.archived).map((s) => ({ id: s.id, name: s.name })) }))}
                accounts={owned.filter((a) => a.subtype !== "credit_card").map((a) => ({ id: a.id, name: a.name }))}
                purchases={purchasesBy.get(line.sourceAccountId) ?? []}
                invoices={invoices.map((i) => ({ id: i.id, label: `${accounts.find((a) => a.id === i.cardAccountId)?.name ?? "Cartão"} · vence ${formatShort(i.dueDate)}`, outstandingCents: i.outstandingCents }))}
              />
            ))}
          </ul>
        )
      ) : (
        <>
          <form className={ui.inline} action="/movimentacoes" role="search">
            <input type="hidden" name="ciclo" value={cycleKey(cycle)} />
            {sp.aba && <input type="hidden" name="aba" value={sp.aba} />}
            <SearchBox defaultValue={sp.q ?? ""} focus={sp.foco === "busca"} />
            <div className={ui.field}>
              <label className={ui.label} htmlFor="conta">
                Conta ou cartão
              </label>
              <select className={ui.select} id="conta" name="conta" defaultValue={sp.conta ?? ""}>
                <option value="">Todas</option>
                {accounts.filter((a) => a.subtype !== "category").map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="categoria">
                Categoria
              </label>
              <select className={ui.select} id="categoria" name="categoria" defaultValue={sp.categoria ?? ""}>
                <option value="">Todas</option>
                {tree.map((p) => (
                  <optgroup key={p.id} label={p.name}>
                    {p.subs.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="tipo">
                Tipo
              </label>
              <select className={ui.select} id="tipo" name="tipo" defaultValue={sp.tipo ?? ""}>
                <option value="">Todos</option>
                {Object.entries(KIND).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="status">
                Situação
              </label>
              <select className={ui.select} id="status" name="status" defaultValue={sp.status ?? ""}>
                <option value="">Prevista ou confirmada</option>
                <option value="confirmed">Confirmada</option>
                <option value="planned">Prevista</option>
                <option value="overdue">Em atraso</option>
                <option value="discarded">Descartada</option>
              </select>
            </div>
            <button className={ui.button} type="submit">
              Filtrar
            </button>
          </form>
          {sp.q && <p className={ui.subtitle}>Busca em todos os ciclos por “{sp.q}”.</p>}

          {rows.length === 0 ? (
            <div className={ui.empty}>
              <p>{tab === "planned" ? "Nenhum previsto até o fim do próximo ciclo." : "Nenhuma movimentação neste ciclo."}</p>
              <Link className={ui.primary} href="/movimentacoes/nova">
                ✦ Novo lançamento
              </Link>
            </div>
          ) : (
            [...byDay.entries()].map(([day, list]) => (
              <section key={day} aria-label={formatLong(day)}>
                <h2 className={ui.dayHeader}>{formatLong(day)}</h2>
                <ul className={ui.list}>
                  {list.map((r) => {
                    const category = r.accounts.find((a) => a.subtype === "category");
                    const money = r.accounts.find((a) => ["bank", "credit_card", "cash", "investment"].includes(a.subtype));
                    return (
                      <li key={r.id} className={ui.item}>
                        <div className={ui.itemMain}>
                          <Link className={ui.itemTitle} href={`/movimentacoes/${r.id}`}>
                            {r.description}
                          </Link>
                          <span className={ui.itemMeta}>
                            {KIND[r.kind]}
                            {category ? ` · ${category.name}` : ""}
                            {money ? ` · ${money.name}` : ""}
                            {r.status === "planned" && <> · {r.overdue ? <span className={ui.warning}>em atraso</span> : "prevista"}</>}
                          </span>
                        </div>
                        <Money value={signed(r)} tone={r.kind === "income" || r.kind === "surplus_release" || r.kind === "investment_yield" ? "sign" : "neutral"} />
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))
          )}
        </>
      )}
    </div>
  );
}

/** Valor com sinal do ponto de vista da usuária: entradas +, saídas −, transferências neutras. */
function signed(r: EntryRow): number {
  if (["income", "surplus_release", "investment_yield", "refund"].includes(r.kind)) return r.amountCents;
  if (["transfer", "card_payment", "opening_balance", "adjustment", "third_party_in", "third_party_out", "settlement"].includes(r.kind)) return r.amountCents;
  return -r.amountCents;
}
