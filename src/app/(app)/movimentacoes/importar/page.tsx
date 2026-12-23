import Link from "next/link";
import ui from "@/components/ui/ui.module.css";
import { PageHeader } from "@/components/shell/page-header";
import { appContext } from "@/server/app-context";
import { listAccounts } from "@/server/finance/accounts";
import { listBatches, type ImportSummary } from "@/server/finance/imports";
import { ImportForm } from "./import-form";

export const metadata = { title: "Importar extrato · Northstar" };

/** Importação: origem → arquivo → deduplicação → conciliação → resumo → revisão. */
export default async function ImportPage() {
  const ctx = await appContext();
  const [accounts, batches] = await Promise.all([listAccounts(ctx), listBatches(ctx)]);
  const sources = accounts.filter((a) => ["bank", "credit_card", "investment"].includes(a.subtype) && !a.archived);
  return (
    <div className={ui.page}>
      <PageHeader title="Importar extrato" actions={<Link className={ui.button} href="/movimentacoes?aba=revisao">Ver revisão</Link>} />
      <section className={ui.card}>
        <ImportForm accounts={sources.map((a) => ({ id: a.id, name: a.name, subtype: a.subtype }))} />
        <p className={ui.hint}>
          OFX é o formato mais confiável. Os modelos CSV do Nubank são provisórios até validarmos com arquivos reais (Fase 4). O mesmo arquivo nunca é importado duas vezes, e linhas repetidas em arquivos com períodos sobrepostos são ignoradas.
        </p>
      </section>
      {batches.length > 0 && (
        <section className={ui.section}>
          <h2 className={ui.sectionTitle}>Últimas importações</h2>
          <ul className={ui.list}>
            {batches.map((b) => {
              const s = b.summary as ImportSummary | null;
              return (
                <li key={b.id} className={ui.item}>
                  <div className={ui.itemMain}>
                    <span className={ui.itemTitle}>{b.account}</span>
                    <span className={ui.itemMeta}>{b.importedAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}</span>
                  </div>
                  {s && (
                    <span className={ui.small}>
                      {s.created} novas · {s.matched} conciliadas · {s.review} revisão
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
