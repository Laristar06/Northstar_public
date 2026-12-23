import { headers } from "next/headers";
import { ActionForm, Submit } from "@/components/ui/action-form";
import { brl } from "@/components/ui/money";
import ui from "@/components/ui/ui.module.css";
import { PageHeader } from "@/components/shell/page-header";
import { formatLong } from "@/domain/dates/dates";
import { appContext } from "@/server/app-context";
import { auth } from "@/server/auth";
import { settingsOf } from "@/server/finance/ctx";
import { listPeople } from "@/server/finance/people";
import { categoriesTree } from "@/server/finance/queries";
import { listHolidays, listRules } from "@/server/finance/settings";
import { SignOutButton } from "@/app/sign-out-button";
import {
  changePasswordAction,
  createCategoryAction,
  holidayAction,
  preferencesAction,
  renamePersonAction,
  revokeOtherSessionsAction,
  revokeSessionAction,
  ruleAction,
  updateCategoryAction,
} from "../actions";
import { BackupCodes, RotateTwoFactor } from "./security-forms";

export const metadata = { title: "Configurações · Northstar" };

export default async function SettingsPage() {
  const ctx = await appContext();
  const a = await auth();
  const h = await headers();
  const [tree, rules, holidays, settings, people, sessions, current] = await Promise.all([
    categoriesTree(ctx),
    listRules(ctx),
    listHolidays(ctx),
    settingsOf(ctx.db, ctx.ownerId),
    listPeople(ctx),
    a.api.listSessions({ headers: h }),
    a.api.getSession({ headers: h }),
  ]);

  return (
    <div className={ui.page}>
      <PageHeader title="Configurações" actions={<SignOutButton />} />

      <section className={ui.card} aria-labelledby="cat-t">
        <h2 id="cat-t" className={ui.sectionTitle}>
          Categorias
        </h2>
        <p className={ui.hint}>Marque como essencial as subcategorias que entram no custo de vida (reserva).</p>
        {tree.map((p) => (
          <details key={p.id} className={ui.details}>
            <summary>
              {p.name} {p.kind === "income" && <span className={ui.muted}>· receitas</span>}
            </summary>
            <ul className={ui.list}>
              {p.subs.map((s) => (
                <li key={s.id} className={ui.item}>
                  <span className={s.archived ? ui.muted : undefined}>
                    {s.name}
                    {s.archived && " (arquivada)"}
                  </span>
                  <div className={ui.actions}>
                    {p.kind === "expense" && (
                      <ActionForm action={updateCategoryAction} className={ui.inline}>
                        <input type="hidden" name="categoryId" value={s.id} />
                        <input type="hidden" name="isEssentialField" value="1" />
                        <input type="hidden" name="isEssential" value={s.isEssential ? "false" : "true"} />
                        <Submit variant="ghost" pendingText="…">
                          {s.isEssential ? "✱ essencial" : "marcar essencial"}
                        </Submit>
                      </ActionForm>
                    )}
                    <ActionForm action={updateCategoryAction} className={ui.inline}>
                      <input type="hidden" name="categoryId" value={s.id} />
                      <input type="hidden" name="archived" value={s.archived ? "false" : "true"} />
                      <Submit variant="ghost" pendingText="…">
                        {s.archived ? "reativar" : "arquivar"}
                      </Submit>
                    </ActionForm>
                  </div>
                </li>
              ))}
            </ul>
            <ActionForm action={createCategoryAction} className={ui.inline} resetOnSuccess>
              <input type="hidden" name="kind" value={p.kind} />
              <input type="hidden" name="parentId" value={p.id} />
              <label className={ui.srOnly} htmlFor={`nc-${p.id}`}>
                Nova subcategoria em {p.name}
              </label>
              <input className={ui.input} id={`nc-${p.id}`} name="name" placeholder={`Nova subcategoria em ${p.name}`} required maxLength={60} />
              {p.kind === "expense" && (
                <label className={ui.check}>
                  <input type="checkbox" name="isEssential" /> essencial
                </label>
              )}
              <Submit variant="button">Adicionar</Submit>
            </ActionForm>
          </details>
        ))}
        <ActionForm action={createCategoryAction} className={ui.inline} resetOnSuccess>
          <input type="hidden" name="kind" value="expense" />
          <label className={ui.srOnly} htmlFor="nc-top">
            Nova categoria
          </label>
          <input className={ui.input} id="nc-top" name="name" placeholder="Nova categoria de despesa" required maxLength={60} />
          <Submit variant="button">Criar</Submit>
        </ActionForm>
      </section>

      <section className={ui.card} aria-labelledby="reg-t">
        <h2 id="reg-t" className={ui.sectionTitle}>
          Regras de categorização
        </h2>
        {rules.length === 0 ? (
          <p className={ui.small}>As regras são criadas quando você corrige uma categoria na revisão (“usar sempre para essa descrição?”).</p>
        ) : (
          <ul className={ui.list}>
            {rules.map((r) => (
              <li key={r.id} className={ui.item}>
                <span className={r.active ? undefined : ui.muted}>
                  “{r.pattern}” → {r.category}
                </span>
                <div className={ui.actions}>
                  <ActionForm action={ruleAction} className={ui.inline}>
                    <input type="hidden" name="op" value="toggle" />
                    <input type="hidden" name="ruleId" value={r.id} />
                    <input type="hidden" name="active" value={r.active ? "false" : "true"} />
                    <Submit variant="ghost" pendingText="…">
                      {r.active ? "desativar" : "ativar"}
                    </Submit>
                  </ActionForm>
                  <ActionForm action={ruleAction} className={ui.inline}>
                    <input type="hidden" name="op" value="delete" />
                    <input type="hidden" name="ruleId" value={r.id} />
                    <Submit variant="ghost" pendingText="…">
                      excluir
                    </Submit>
                  </ActionForm>
                </div>
              </li>
            ))}
          </ul>
        )}
        <ActionForm action={ruleAction} className={ui.inline} resetOnSuccess>
          <input type="hidden" name="op" value="create" />
          <div className={ui.field}>
            <label className={ui.label} htmlFor="rule-p">
              Se a descrição contém
            </label>
            <input className={ui.input} id="rule-p" name="pattern" required minLength={2} maxLength={60} />
          </div>
          <div className={ui.field}>
            <label className={ui.label} htmlFor="rule-c">
              Categoria
            </label>
            <select className={ui.select} id="rule-c" name="categoryId">
              {tree
                .filter((p) => p.kind === "expense")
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
          <Submit variant="button">Criar regra</Submit>
        </ActionForm>
      </section>

      <section className={ui.card} aria-labelledby="fer-t">
        <h2 id="fer-t" className={ui.sectionTitle}>
          Feriados extras
        </h2>
        <p className={ui.hint}>Feriados nacionais já estão incluídos. Adicione os locais e os dias sem expediente bancário.</p>
        <ul className={ui.list}>
          {holidays.map((hd) => (
            <li key={hd.id} className={ui.item}>
              <span>
                {formatLong(hd.date)} · {hd.name}
              </span>
              <ActionForm action={holidayAction} className={ui.inline}>
                <input type="hidden" name="op" value="remove" />
                <input type="hidden" name="holidayId" value={hd.id} />
                <Submit variant="ghost" pendingText="…">
                  remover
                </Submit>
              </ActionForm>
            </li>
          ))}
        </ul>
        <ActionForm action={holidayAction} className={ui.inline} resetOnSuccess>
          <input type="hidden" name="op" value="add" />
          <input className={ui.input} name="date" type="date" required aria-label="Data" />
          <input className={ui.input} name="name" placeholder="Nome" required maxLength={60} aria-label="Nome do feriado" />
          <Submit variant="button">Adicionar</Submit>
        </ActionForm>
        <ActionForm action={holidayAction} className={ui.inline}>
          <input type="hidden" name="op" value="bank" />
          <Submit variant="ghost">Adicionar Carnaval e Corpus Christi (bancos fechados)</Submit>
        </ActionForm>
      </section>

      <section className={ui.card} aria-labelledby="pref-t" id="preferencias">
        <h2 id="pref-t" className={ui.sectionTitle}>
          Preferências
        </h2>
        <ActionForm action={preferencesAction} className={ui.inline}>
          <div className={ui.field}>
            <label className={ui.label} htmlFor="p-res">
              Meta da reserva (meses de custo essencial)
            </label>
            <input className={`${ui.input} num`} id="p-res" name="reserveMonths" type="number" min={1} max={36} defaultValue={settings?.reserveMonths ?? 6} />
          </div>
          <div className={ui.field}>
            <label className={ui.label} htmlFor="p-fi">
              Sua parte na ajuda do familiar
            </label>
            <input className={`${ui.input} num`} id="p-fi" name="relativeIncome" inputMode="decimal" defaultValue={brl(settings?.relativeIncomeCents ?? 0).replace("R$ ", "")} />
          </div>
          <Submit variant="button">Salvar</Submit>
        </ActionForm>
        {people
          .filter((p) => p.kind !== "self")
          .map((p) => (
            <ActionForm key={p.id} action={renamePersonAction} className={ui.inline}>
              <input type="hidden" name="personId" value={p.id} />
              <div className={ui.field}>
                <label className={ui.label} htmlFor={`pn-${p.id}`}>
                  {p.role === "relative" ? "Nome do familiar" : "Nome do parceiro"}
                </label>
                <input className={ui.input} id={`pn-${p.id}`} name="name" defaultValue={p.name} maxLength={60} />
              </div>
              <Submit variant="button">Renomear</Submit>
            </ActionForm>
          ))}
      </section>

      <section className={ui.card} aria-labelledby="seg-t">
        <h2 id="seg-t" className={ui.sectionTitle}>
          Segurança
        </h2>
        <h3 className={ui.sectionTitle}>Sessões ativas</h3>
        <ul className={ui.list}>
          {sessions.map((s) => (
            <li key={s.id} className={ui.item}>
              <div className={ui.itemMain}>
                <span className={ui.itemTitle}>
                  {describeAgent(s.userAgent)}
                  {s.token === current?.session.token && <span className={ui.badge}>esta</span>}
                </span>
                <span className={ui.itemMeta}>desde {new Date(s.createdAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}</span>
              </div>
              {s.token !== current?.session.token && (
                <ActionForm action={revokeSessionAction} className={ui.inline}>
                  <input type="hidden" name="sessionId" value={s.id} />
                  <Submit variant="ghost" pendingText="…">
                    encerrar
                  </Submit>
                </ActionForm>
              )}
            </li>
          ))}
        </ul>
        {sessions.length > 1 && (
          <ActionForm action={revokeOtherSessionsAction} className={ui.inline}>
            <Submit variant="button">Encerrar todas as outras</Submit>
          </ActionForm>
        )}

        <h3 className={ui.sectionTitle}>Senha</h3>
        <ActionForm action={changePasswordAction} resetOnSuccess>
          <div className={ui.inline}>
            <input className={ui.input} name="currentPassword" type="password" autoComplete="current-password" placeholder="Senha atual" aria-label="Senha atual" required />
            <input className={ui.input} name="newPassword" type="password" autoComplete="new-password" placeholder="Nova senha (12+ caracteres)" aria-label="Nova senha" minLength={12} required />
            <input className={ui.input} name="confirm" type="password" autoComplete="new-password" placeholder="Repita a nova senha" aria-label="Repita a nova senha" minLength={12} required />
          </div>
          <Submit variant="button">Trocar senha</Submit>
        </ActionForm>

        <h3 className={ui.sectionTitle}>Verificação em duas etapas</h3>
        <RotateTwoFactor />
        <BackupCodes />
      </section>

      <section className={ui.card} aria-labelledby="dados-t">
        <h2 id="dados-t" className={ui.sectionTitle}>
          Dados
        </h2>
        <p className={ui.small}>O backup automático roda todo domingo (criptografado, no repositório privado). Exporte também antes de reabrir um ciclo ou de mudanças grandes.</p>
        <a className={ui.button} href="/api/exportar" download>
          Exportar meus dados (JSON)
        </a>
      </section>
    </div>
  );
}

function describeAgent(ua: string | null | undefined): string {
  if (!ua) return "Dispositivo desconhecido";
  const os = /iPhone|iPad/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "Dispositivo";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "navegador";
  return `${browser} · ${os}`;
}
