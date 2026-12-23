"use client";

import { useEffect, useState } from "react";
import { ActionForm, Submit } from "@/components/ui/action-form";
import { brl } from "@/components/ui/money";
import ui from "@/components/ui/ui.module.css";
import { createEntryAction } from "../../actions";

type Account = { id: string; name: string; subtype: string };
type Tree = Array<{ id: string; name: string; kind: string; subs: Array<{ id: string; name: string }> }>;

const TYPES = [
  ["expense", "Gastei"],
  ["income", "Recebi"],
  ["transfer", "Transferi entre minhas contas"],
  ["card_payment", "Paguei uma fatura"],
  ["expense_by_partner", "Pago pelo parceiro (minha parte)"],
  ["settlement", "Acerto com o parceiro"],
  ["relative_in", "Chegou dinheiro do familiar"],
  ["relative_out", "Paguei com dinheiro do familiar"],
] as const;

/** F1 — lançamento rápido: valor → categoria → conta → [dividir, parcelas, data]. */
export function EntryForm({ initialType, today, accounts, invoices, tree, partnerName, relativeIncomeCents }: { initialType?: string; today: string; accounts: Account[]; invoices: Array<{ id: string; label: string; outstandingCents: number }>; tree: Tree; partnerName: string; relativeIncomeCents: number }) {
  const [type, setType] = useState<string>(TYPES.some(([t]) => t === initialType) ? initialType! : "expense");
  const [sourceId, setSourceId] = useState(accounts[0]?.id ?? "");
  const [split, setSplit] = useState(false);
  const [invoiceId, setInvoiceId] = useState(invoices[0]?.id ?? "");
  const [formKey, setFormKey] = useState(0);
  const banks = accounts.filter((a) => a.subtype !== "credit_card");
  const isCard = accounts.find((a) => a.id === sourceId)?.subtype === "credit_card";
  const partner = partnerName;

  // padrão: a última conta usada
  useEffect(() => {
    const last = window.localStorage.getItem("northstar:last-source");
    if (last && accounts.some((a) => a.id === last)) setSourceId(last);
  }, [accounts]);

  const label = (t: string) => TYPES.find(([k]) => k === t)?.[1].replace("parceiro", partner) ?? t;
  const invoice = invoices.find((i) => i.id === invoiceId);

  return (
    <ActionForm
      key={formKey}
      action={createEntryAction}
      onResult={(s) => {
        if (s?.ok) {
          window.localStorage.setItem("northstar:last-source", sourceId);
          setFormKey((k) => k + 1);
        }
      }}
    >
      <fieldset className={ui.fieldset}>
        <legend className={ui.legend}>O que aconteceu</legend>
        <div className={ui.actions} role="radiogroup" aria-label="Tipo">
          {TYPES.map(([t]) => (
            <label key={t} className={type === t ? ui.primary : ui.button}>
              <input className={ui.srOnly} type="radio" name="type" value={t} checked={type === t} onChange={() => setType(t)} />
              {label(t)}
            </label>
          ))}
        </div>
      </fieldset>

      <div className={ui.inline}>
        <Field label={type === "expense_by_partner" ? "Valor total da compra" : "Valor"} id="amount">
          <input className={`${ui.input} num`} id="amount" name="amount" inputMode="decimal" placeholder="0,00" required autoFocus defaultValue={type === "card_payment" && invoice ? brl(invoice.outstandingCents).replace("R$ ", "") : undefined} key={`${type}-${invoiceId}`} />
        </Field>
        <Field label={type === "expense_by_partner" ? "Data da 1ª parcela" : "Data"} id="date">
          <input className={ui.input} id="date" name="date" type="date" defaultValue={today} required />
        </Field>
      </div>

      {["expense", "expense_by_partner", "income", "relative_out"].includes(type) && (
        <Field label="Descrição" id="description">
          <input className={ui.input} id="description" name="description" maxLength={140} required placeholder={type === "relative_out" ? "Boleto do familiar…" : "Mercado, salário…"} />
        </Field>
      )}

      {["expense", "expense_by_partner", "income"].includes(type) && <CategorySelect tree={tree.filter((t) => t.kind === (type === "income" ? "income" : "expense"))} />}

      {type === "expense" && (
        <Field label="Conta ou cartão" id="sourceId">
          <select className={ui.select} id="sourceId" name="sourceId" value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          {isCard && <span className={ui.hint}>Ao salvar, mostramos em qual fatura a compra cai.</span>}
        </Field>
      )}

      {["income", "relative_in", "relative_out", "settlement"].includes(type) && <AccountSelect name="accountId" label="Conta" accounts={banks} />}

      {type === "income" && (
        <label className={ui.check}>
          <input type="checkbox" name="isSalary" /> É salário (se cair antes do dia 10, conta no ciclo do dia 10)
        </label>
      )}

      {type === "transfer" && (
        <div className={ui.inline}>
          <AccountSelect name="fromId" label="De" accounts={banks} />
          <AccountSelect name="toId" label="Para" accounts={banks} defaultIndex={1} />
        </div>
      )}

      {type === "card_payment" &&
        (invoices.length === 0 ? (
          <p className={ui.small}>Nenhuma fatura em aberto.</p>
        ) : (
          <div className={ui.inline}>
            <Field label="Fatura" id="invoiceId">
              <select className={ui.select} id="invoiceId" name="invoiceId" value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)}>
                {invoices.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.label} · {brl(i.outstandingCents)}
                  </option>
                ))}
              </select>
            </Field>
            <AccountSelect name="fromId" label="Pago com" accounts={banks.filter((a) => a.subtype === "bank")} />
          </div>
        ))}

      {type === "relative_in" && (
        <Field label="Sua parte (convênio) que vira receita" id="myIncome">
          <input className={`${ui.input} num`} id="myIncome" name="myIncome" inputMode="decimal" defaultValue={brl(relativeIncomeCents).replace("R$ ", "")} />
          <span className={ui.hint}>O resto fica no caixa do familiar. A sobra do dia vira receita à meia-noite.</span>
        </Field>
      )}

      {type === "settlement" && (
        <Field label="Quem pagou" id="direction">
          <select className={ui.select} id="direction" name="direction">
            <option value="receive">{partner} me pagou</option>
            <option value="pay">Eu paguei {partner}</option>
          </select>
          <span className={ui.hint}>Para quitar itens específicos, use Pessoas › {partner}.</span>
        </Field>
      )}

      {(type === "expense" || type === "expense_by_partner") && (
        <fieldset className={ui.fieldset}>
          <legend className={ui.legend}>Opcional</legend>
          {type === "expense" && (
            <label className={ui.check}>
              <input type="checkbox" name="split" checked={split} onChange={(e) => setSplit(e.target.checked)} /> Dividir com {partner}
            </label>
          )}
          {type === "expense_by_partner" && <input type="hidden" name="split" value="on" />}
          {(split || type === "expense_by_partner") && (
            <div className={ui.inline}>
              <Field label="Minha parte (%)" id="myPercent">
                <input className={`${ui.input} num`} id="myPercent" name="myPercent" type="number" min={0} max={100} step={1} defaultValue={50} />
              </Field>
              <Field label="Acerto" id="settleMode">
                <select className={ui.select} id="settleMode" name="settleMode" defaultValue={type === "expense_by_partner" ? "cycle" : "item"}>
                  <option value="item">Item a item (água, energia, aluguel)</option>
                  <option value="cycle">No fim do ciclo (pets, casa, parcelas)</option>
                </select>
              </Field>
            </div>
          )}
          {(isCard && type === "expense") || type === "expense_by_partner" ? (
            <Field label="Parcelas" id="installments">
              <input className={`${ui.input} num`} id="installments" name="installments" type="number" min={1} max={72} defaultValue={1} />
            </Field>
          ) : null}
          <Field label="Nota" id="notes">
            <input className={ui.input} id="notes" name="notes" maxLength={500} />
          </Field>
        </fieldset>
      )}

      <Submit>Salvar</Submit>
    </ActionForm>
  );
}

function Field({ label, id, children }: { label: string; id: string; children: React.ReactNode }) {
  return (
    <div className={ui.field}>
      <label className={ui.label} htmlFor={id}>
        {label}
      </label>
      {children}
    </div>
  );
}

function AccountSelect({ name, label, accounts, defaultIndex = 0 }: { name: string; label: string; accounts: Account[]; defaultIndex?: number }) {
  return (
    <Field label={label} id={name}>
      <select className={ui.select} id={name} name={name} defaultValue={accounts[defaultIndex]?.id ?? accounts[0]?.id}>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

function CategorySelect({ tree }: { tree: Tree }) {
  return (
    <Field label="Categoria" id="categoryId">
      <select className={ui.select} id="categoryId" name="categoryId" required>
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
    </Field>
  );
}
