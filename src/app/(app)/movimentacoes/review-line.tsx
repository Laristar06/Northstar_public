"use client";

import { useState } from "react";
import { ActionForm, Submit } from "@/components/ui/action-form";
import { brl } from "@/components/ui/money";
import ui from "@/components/ui/ui.module.css";
import { suggestPattern } from "@/domain/import/text";
import { formatShort } from "@/domain/dates/dates";
import { resolveReviewAction } from "../actions";

type Tree = Array<{ id: string; name: string; kind: string; subs: Array<{ id: string; name: string }> }>;

/** Um item da fila de revisão: categorizar, vincular, reclassificar ou ignorar. */
export function ReviewLine({
  line,
  tree,
  accounts,
  invoices,
  purchases,
}: {
  line: { id: string; date: string; amountCents: number; description: string; reason: string; accountName: string; candidates: string[]; sourceAccountId: string };
  tree: Tree;
  accounts: Array<{ id: string; name: string }>;
  invoices: Array<{ id: string; label: string; outstandingCents: number }>;
  purchases: Array<{ id: string; label: string }>;
}) {
  const [mode, setMode] = useState<"categorize" | "reclassify" | null>(null);
  const [as, setAs] = useState("income");
  const outgoing = line.amountCents < 0;
  const expenseTree = tree.filter((t) => t.kind === "expense");
  const incomeTree = tree.filter((t) => t.kind === "income");

  return (
    <li className={ui.card}>
      <div className={ui.cardRow}>
        <div className={ui.itemMain}>
          <span className={ui.itemTitle}>{line.description}</span>
          <span className={ui.itemMeta}>
            {formatShort(line.date)} · {line.accountName}
          </span>
        </div>
        <span className="num">{brl(line.amountCents)}</span>
      </div>
      <p className={`${ui.small} ${ui.warning}`}>{line.reason}</p>
      <div className={ui.actions}>
        {outgoing && (
          <button type="button" className={ui.button} onClick={() => setMode("categorize")} aria-expanded={mode === "categorize"}>
            Escolher categoria
          </button>
        )}
        <button type="button" className={ui.button} onClick={() => setMode("reclassify")} aria-expanded={mode === "reclassify"}>
          Classificar como…
        </button>
        {line.candidates.map((c, i) => (
          <ActionForm key={c} action={resolveReviewAction} className={ui.inline}>
            <input type="hidden" name="action" value="link" />
            <input type="hidden" name="lineId" value={line.id} />
            <input type="hidden" name="entryId" value={c} />
            <Submit variant="button" pendingText="…">
              Vincular à sugestão {line.candidates.length > 1 ? i + 1 : ""}
            </Submit>
          </ActionForm>
        ))}
        <ActionForm action={resolveReviewAction} className={ui.inline}>
          <input type="hidden" name="action" value="ignore" />
          <input type="hidden" name="lineId" value={line.id} />
          <Submit variant="ghost" pendingText="…">
            Ignorar
          </Submit>
        </ActionForm>
      </div>

      {mode === "categorize" && (
        <ActionForm action={resolveReviewAction}>
          <input type="hidden" name="action" value="categorize" />
          <input type="hidden" name="lineId" value={line.id} />
          <CategorySelect tree={expenseTree} id={`cat-${line.id}`} />
          <label className={ui.check}>
            <input type="checkbox" name="createRule" defaultChecked />
            Usar sempre para essa descrição?
          </label>
          <div className={ui.field}>
            <label className={ui.label} htmlFor={`pat-${line.id}`}>
              Texto da regra
            </label>
            <input className={ui.input} id={`pat-${line.id}`} name="pattern" defaultValue={suggestPattern(line.description)} maxLength={60} />
          </div>
          <Submit>Salvar</Submit>
        </ActionForm>
      )}

      {mode === "reclassify" && (
        <ActionForm action={resolveReviewAction}>
          <input type="hidden" name="action" value="reclassify" />
          <input type="hidden" name="lineId" value={line.id} />
          <div className={ui.field}>
            <label className={ui.label} htmlFor={`as-${line.id}`}>
              O que é
            </label>
            <select className={ui.select} id={`as-${line.id}`} name="as" value={as} onChange={(e) => setAs(e.target.value)}>
              {!outgoing && <option value="income">Receita</option>}
              <option value="transfer">Transferência entre minhas contas</option>
              {!outgoing && <option value="relative_in">Entrada do familiar</option>}
              {outgoing && <option value="relative_out">Paguei com dinheiro do familiar</option>}
              <option value="settlement">Acerto com o parceiro</option>
              {!outgoing && <option value="refund">Estorno de uma compra</option>}
              {outgoing && invoices.length > 0 && <option value="card_payment">Pagamento de fatura</option>}
            </select>
          </div>
          {as === "income" && (
            <>
              <CategorySelect tree={incomeTree} id={`inc-${line.id}`} />
              <label className={ui.check}>
                <input type="checkbox" name="isSalary" /> É salário
              </label>
            </>
          )}
          {as === "transfer" && (
            <div className={ui.field}>
              <label className={ui.label} htmlFor={`cp-${line.id}`}>
                {outgoing ? "Para qual conta" : "De qual conta"}
              </label>
              <select className={ui.select} id={`cp-${line.id}`} name="counterpartId" required>
                {accounts
                  .filter((a) => a.id !== line.sourceAccountId)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
              </select>
            </div>
          )}
          {as === "refund" && (
            <div className={ui.field}>
              <label className={ui.label} htmlFor={`orig-${line.id}`}>
                Compra original
              </label>
              <select className={ui.select} id={`orig-${line.id}`} name="originalEntryId" required>
                {purchases.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              {purchases.length === 0 && <span className={ui.hint}>Nenhuma compra confirmada nesta conta.</span>}
            </div>
          )}
          {as === "card_payment" && (
            <div className={ui.field}>
              <label className={ui.label} htmlFor={`inv-${line.id}`}>
                Fatura
              </label>
              <select className={ui.select} id={`inv-${line.id}`} name="invoiceId" required>
                {invoices.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.label} · {brl(i.outstandingCents)}
                  </option>
                ))}
              </select>
            </div>
          )}
          <Submit>Salvar</Submit>
        </ActionForm>
      )}
    </li>
  );
}

function CategorySelect({ tree, id }: { tree: Tree; id: string }) {
  return (
    <div className={ui.field}>
      <label className={ui.label} htmlFor={id}>
        Categoria
      </label>
      <select className={ui.select} id={id} name="categoryId" required>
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
  );
}
