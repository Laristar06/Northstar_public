"use client";

import { useState } from "react";
import { ActionForm, Submit } from "@/components/ui/action-form";
import ui from "@/components/ui/ui.module.css";
import { createRecurrenceAction } from "../actions";

type Tree = Array<{ id: string; name: string; kind: string; subs: Array<{ id: string; name: string }> }>;

/** Recorrência. */
export function RecurrenceForm({ today, tree, accounts }: { today: string; tree: Tree; accounts: Array<{ id: string; name: string; subtype: string }> }) {
  const [type, setType] = useState("expense");
  const [frequency, setFrequency] = useState("monthly");
  const [split, setSplit] = useState(false);
  const banks = accounts.filter((a) => a.subtype !== "credit_card");
  const sources = type === "expense" ? accounts : banks;
  return (
    <ActionForm action={createRecurrenceAction} resetOnSuccess>
      <div className={ui.inline}>
        <div className={ui.field}>
          <label className={ui.label} htmlFor="r-type">
            Tipo
          </label>
          <select className={ui.select} id="r-type" name="type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="expense">Despesa</option>
            <option value="income">Receita</option>
            <option value="transfer">Transferência (ex.: envelope Banco Principal → Nubank)</option>
            <option value="pay_partner">Pagar ao parceiro (ex.: aluguel)</option>
            <option value="receive_partner">Receber do parceiro</option>
          </select>
        </div>
        <div className={ui.field}>
          <label className={ui.label} htmlFor="r-desc">
            Descrição
          </label>
          <input className={ui.input} id="r-desc" name="description" required maxLength={140} />
        </div>
      </div>
      <div className={ui.inline}>
        <div className={ui.field}>
          <label className={ui.label} htmlFor="r-amount">
            Valor
          </label>
          <input className={`${ui.input} num`} id="r-amount" name="amount" inputMode="decimal" required />
        </div>
        <div className={ui.field}>
          <label className={ui.label} htmlFor="r-mode">
            Tipo de valor
          </label>
          <select className={ui.select} id="r-mode" name="amountMode">
            <option value="fixed">Fixo</option>
            <option value="variable">Variável (média dos 3 últimos)</option>
          </select>
        </div>
        <div className={ui.field}>
          <label className={ui.label} htmlFor="r-freq">
            Frequência
          </label>
          <select className={ui.select} id="r-freq" name="frequency" value={frequency} onChange={(e) => setFrequency(e.target.value)}>
            <option value="monthly">Mensal</option>
            <option value="weekly">Semanal</option>
          </select>
        </div>
        {frequency === "monthly" ? (
          <div className={ui.field}>
            <label className={ui.label} htmlFor="r-day">
              Dia do mês
            </label>
            <input className={`${ui.input} num`} id="r-day" name="day" type="number" min={1} max={31} required defaultValue={10} />
          </div>
        ) : (
          <div className={ui.field}>
            <label className={ui.label} htmlFor="r-wd">
              Dia da semana
            </label>
            <select className={ui.select} id="r-wd" name="weekday" defaultValue={1}>
              {["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"].map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className={ui.field}>
          <label className={ui.label} htmlFor="r-bd">
            Se cair em dia não útil
          </label>
          <select className={ui.select} id="r-bd" name="businessDayRule" defaultValue={type === "income" ? "previous" : "none"} key={type}>
            <option value="none">Manter a data</option>
            <option value="previous">Dia útil anterior</option>
            <option value="next">Próximo dia útil</option>
          </select>
        </div>
      </div>
      {(type === "expense" || type === "income") && (
        <div className={ui.field}>
          <label className={ui.label} htmlFor="r-cat">
            Categoria
          </label>
          <select className={ui.select} id="r-cat" name="categoryId" required>
            {tree
              .filter((t) => t.kind === (type === "income" ? "income" : "expense"))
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
      )}
      <div className={ui.inline}>
        <div className={ui.field}>
          <label className={ui.label} htmlFor="r-src">
            {type === "income" ? "Entra em" : type === "receive_partner" ? "Recebe em" : "Sai de"}
          </label>
          <select className={ui.select} id="r-src" name="sourceAccountId">
            {sources.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
        {type === "transfer" && (
          <div className={ui.field}>
            <label className={ui.label} htmlFor="r-dst">
              Para
            </label>
            <select className={ui.select} id="r-dst" name="targetAccountId" defaultValue={banks[1]?.id}>
              {banks.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className={ui.field}>
          <label className={ui.label} htmlFor="r-start">
            Começa em
          </label>
          <input className={ui.input} id="r-start" name="startsOn" type="date" defaultValue={today} required />
        </div>
        <div className={ui.field}>
          <label className={ui.label} htmlFor="r-end">
            Termina em (opcional)
          </label>
          <input className={ui.input} id="r-end" name="endsOn" type="date" />
        </div>
      </div>
      {type === "income" && (
        <label className={ui.check}>
          <input type="checkbox" name="isSalary" /> É salário (dia 10 não útil: entra no dia útil anterior e conta no ciclo do dia 10)
        </label>
      )}
      {type === "expense" && (
        <>
          <label className={ui.check}>
            <input type="checkbox" name="split" checked={split} onChange={(e) => setSplit(e.target.checked)} /> Dividir com o parceiro
          </label>
          {split && (
            <div className={ui.inline}>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="r-pct">
                  Minha parte (%)
                </label>
                <input className={`${ui.input} num`} id="r-pct" name="myPercent" type="number" min={0} max={100} defaultValue={50} />
              </div>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="r-sm">
                  Acerto
                </label>
                <select className={ui.select} id="r-sm" name="settleMode">
                  <option value="item">Item a item</option>
                  <option value="cycle">No fim do ciclo</option>
                </select>
              </div>
            </div>
          )}
        </>
      )}
      <Submit>Criar recorrência</Submit>
    </ActionForm>
  );
}
