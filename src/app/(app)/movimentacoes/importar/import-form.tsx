"use client";

import { useState } from "react";
import { ActionForm, Submit } from "@/components/ui/action-form";
import ui from "@/components/ui/ui.module.css";
import { importAction } from "../../actions";

export function ImportForm({ accounts }: { accounts: Array<{ id: string; name: string; subtype: string }> }) {
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const subtype = accounts.find((a) => a.id === accountId)?.subtype;
  return (
    <ActionForm action={importAction} resetOnSuccess>
      <div className={ui.inline}>
        <div className={ui.field}>
          <label className={ui.label} htmlFor="accountId">
            De qual conta ou cartão
          </label>
          <select className={ui.select} id="accountId" name="accountId" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
        <div className={ui.field}>
          <label className={ui.label} htmlFor="format">
            Formato
          </label>
          <select className={ui.select} id="format" name="format" key={subtype}>
            <option value="ofx">OFX</option>
            {subtype === "credit_card" ? <option value="nubank_cartao_csv">CSV da fatura Nubank</option> : <option value="nubank_conta_csv">CSV da conta Nubank</option>}
          </select>
        </div>
      </div>
      <div className={ui.field}>
        <label className={ui.label} htmlFor="file">
          Arquivo (até 2 MB)
        </label>
        <input className={ui.input} id="file" name="file" type="file" accept=".ofx,.csv,.txt,application/x-ofx,text/csv" required />
      </div>
      <Submit pendingText="Importando…">Importar</Submit>
    </ActionForm>
  );
}
