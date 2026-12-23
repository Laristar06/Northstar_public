import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, Submit } from "@/components/ui/action-form";
import { Money, brl } from "@/components/ui/money";
import ui from "@/components/ui/ui.module.css";
import { PageHeader } from "@/components/shell/page-header";
import { formatLong, today } from "@/domain/dates/dates";
import { suggestPattern } from "@/domain/import/text";
import { appContext } from "@/server/app-context";
import { categoriesTree, entryDetail } from "@/server/finance/queries";
import { confirmPlannedAction, createEntryAction, deleteEntryAction, discardPlannedAction, editEntryAction } from "../../actions";

export const metadata = { title: "Movimentação · Northstar" };

const ACTION: Record<string, string> = { create: "Criada", update: "Alterada", delete: "Excluída", confirm: "Confirmada", discard: "Descartada", settle: "Acerto", surplus_now: "Sobra liberada" };

export default async function EntryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const ctx = await appContext();
  const d = await entryDetail(ctx, id);
  if (!d || d.entry.deletedAt) notFound();
  const tree = await categoriesTree(ctx);
  const e = d.entry;
  const closed = d.cycle.status === "closed";
  const face = d.postings.reduce((a, p) => a + (p.amountCents > 0 ? p.amountCents : 0), 0);
  const category = d.postings.find((p) => p.account.subtype === "category");
  const categoryKind = category?.account.kind;
  const canRefund = e.kind === "purchase" && e.status === "confirmed" && d.postings.some((p) => ["bank", "credit_card", "cash", "investment"].includes(p.account.subtype));

  return (
    <div className={ui.page}>
      <PageHeader title={e.description} subtitle={`${e.status === "planned" ? "Prevista" : e.status === "discarded" ? "Descartada" : "Confirmada"}${closed ? " · ciclo fechado" : ""}`} actions={<Link className={ui.button} href="/movimentacoes">Voltar</Link>} />

      <section className={ui.card} aria-label="Resumo">
        <p className={`${ui.big} num`}>{brl(face)}</p>
        <table className={ui.table}>
          <tbody>
            <tr>
              <th scope="row">Competência</th>
              <td>
                {formatLong(e.date)} · ciclo {formatLong(d.cycle.startDate)} → {formatLong(d.cycle.endDate)}
              </td>
            </tr>
            <tr>
              <th scope="row">Caixa</th>
              <td>{formatLong(d.cashDate)}</td>
            </tr>
            {d.invoices[0] && (
              <tr>
                <th scope="row">Fatura</th>
                <td>vence {formatLong(d.invoices[0].dueDate)} · pagamento planejado {formatLong(d.invoices[0].plannedPaymentDate)}</td>
              </tr>
            )}
            {d.recurrence && (
              <tr>
                <th scope="row">Recorrência</th>
                <td>{d.recurrence.description}</td>
              </tr>
            )}
            {e.installmentNumber && (
              <tr>
                <th scope="row">Parcela</th>
                <td>{e.installmentNumber}</td>
              </tr>
            )}
            {d.importLines[0] && (
              <tr>
                <th scope="row">Extrato</th>
                <td>{d.importLines[0].rawDescription}</td>
              </tr>
            )}
            {e.notes && (
              <tr>
                <th scope="row">Nota</th>
                <td>{e.notes}</td>
              </tr>
            )}
          </tbody>
        </table>
        <h2 className={ui.sectionTitle}>Lançamentos</h2>
        <ul className={ui.list}>
          {d.postings.map((p) => (
            <li key={p.id} className={ui.item}>
              <span>
                {p.account.name}
                {p.settleMode && <span className={ui.muted}> · acerto {p.settleMode === "item" ? "item a item" : "no ciclo"}{p.settledBy ? " · quitado" : ""}</span>}
              </span>
              <Money value={p.amountCents} />
            </li>
          ))}
        </ul>
      </section>

      {e.status === "planned" && (
        <section className={ui.card} aria-label="Confirmar previsto">
          <h2 className={ui.sectionTitle}>Previsto</h2>
          <ActionForm action={confirmPlannedAction} className={ui.inline}>
            <input type="hidden" name="entryId" value={e.id} />
            <div className={ui.field}>
              <label className={ui.label} htmlFor="c-amount">
                Valor real
              </label>
              <input className={`${ui.input} num`} id="c-amount" name="amount" defaultValue={brl(face).replace("R$ ", "")} inputMode="decimal" />
            </div>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="c-date">
                Data
              </label>
              <input className={ui.input} id="c-date" name="date" type="date" defaultValue={e.date} />
            </div>
            <Submit>Confirmar</Submit>
          </ActionForm>
          <ActionForm action={discardPlannedAction} className={ui.inline}>
            <input type="hidden" name="entryId" value={e.id} />
            <Submit variant="button">Descartar (não vai acontecer)</Submit>
          </ActionForm>
        </section>
      )}

      <section className={ui.card} aria-label="Editar">
        <h2 className={ui.sectionTitle}>Editar</h2>
        <ActionForm action={editEntryAction}>
          <input type="hidden" name="entryId" value={e.id} />
          <div className={ui.field}>
            <label className={ui.label} htmlFor="e-desc">
              Descrição
            </label>
            <input className={ui.input} id="e-desc" name="description" defaultValue={e.description} maxLength={140} />
          </div>
          {category && categoryKind && (
            <>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="e-cat">
                  Categoria
                </label>
                <select className={ui.select} id="e-cat" name="categoryId" defaultValue={category.account.id}>
                  {tree
                    .filter((t) => t.kind === categoryKind)
                    .map((p) => (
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
              {e.source === "import" && (
                <>
                  <label className={ui.check}>
                    <input type="checkbox" name="createRule" /> Usar sempre essa categoria para essa descrição?
                  </label>
                  <input type="hidden" name="rulePattern" value={suggestPattern(d.importLines[0]?.rawDescription ?? e.description)} />
                </>
              )}
            </>
          )}
          <div className={ui.field}>
            <label className={ui.label} htmlFor="e-notes">
              Nota
            </label>
            <input className={ui.input} id="e-notes" name="notes" defaultValue={e.notes ?? ""} maxLength={500} />
          </div>
          {!closed && !e.installmentPlanId && (
            <div className={ui.inline}>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="e-amount">
                  Valor
                </label>
                <input className={`${ui.input} num`} id="e-amount" name="amount" defaultValue={brl(face).replace("R$ ", "")} inputMode="decimal" />
              </div>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="e-date">
                  Data
                </label>
                <input className={ui.input} id="e-date" name="date" type="date" defaultValue={e.date} />
              </div>
            </div>
          )}
          {closed && <p className={ui.hint}>Ciclo fechado: só descrição, nota e categoria podem mudar. Para mudar valor ou data, reabra o ciclo em Planejamento.</p>}
          <Submit>Salvar alterações</Submit>
        </ActionForm>
      </section>

      {canRefund && (
        <section className={ui.card} aria-label="Estornar">
          <h2 className={ui.sectionTitle}>Estorno ou reembolso</h2>
          <p className={ui.small}>Entra no ciclo em que acontece e reduz a despesa (não é receita). {e.installmentPlanId ? "Em compra parcelada, as parcelas futuras são canceladas." : ""}</p>
          <ActionForm action={createEntryAction} className={ui.inline}>
            <input type="hidden" name="type" value="refund" />
            <input type="hidden" name="originalEntryId" value={e.id} />
            <div className={ui.field}>
              <label className={ui.label} htmlFor="r-amount">
                Valor estornado
              </label>
              <input className={`${ui.input} num`} id="r-amount" name="amount" inputMode="decimal" required />
            </div>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="r-date">
                Data do estorno
              </label>
              <input className={ui.input} id="r-date" name="date" type="date" defaultValue={today()} required />
            </div>
            <Submit variant="button">Registrar estorno</Submit>
          </ActionForm>
        </section>
      )}

      {!closed && (
        <section className={ui.card} aria-label="Excluir">
          <ActionForm action={deleteEntryAction} className={ui.inline}>
            <input type="hidden" name="entryId" value={e.id} />
            <div className={ui.field}>
              <label className={ui.label} htmlFor="d-reason">
                Motivo da exclusão (opcional)
              </label>
              <input className={ui.input} id="d-reason" name="reason" maxLength={200} />
            </div>
            <Submit variant="danger" pendingText="Excluindo…">
              Excluir
            </Submit>
          </ActionForm>
          {d.importLines.length > 0 && <p className={ui.hint}>A linha do extrato volta para a revisão.</p>}
        </section>
      )}

      {d.history.length > 0 && (
        <section className={ui.section} aria-label="Histórico">
          <h2 className={ui.sectionTitle}>Histórico</h2>
          <ul className={ui.list}>
            {d.history.map((h) => (
              <li key={h.id} className={ui.item}>
                <span>
                  {ACTION[h.action] ?? h.action}
                  {h.reason ? ` · ${h.reason}` : ""}
                </span>
                <span className={ui.itemMeta}>{h.at.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
