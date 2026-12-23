import { redirect } from "next/navigation";
import { getSession } from "@/server/session";
import { RotateTwoFactor } from "@/app/(app)/configuracoes/security-forms";
import { Brand } from "../brand";
import styles from "../auth.module.css";
import { SetupTwoFactor } from "./setup-two-factor";

export const metadata = { title: "Verificação em duas etapas · Northstar" };

/**
 * Sem 2FA: primeira ativação. Com 2FA e ?recuperacao=1 (entrou com código de recuperação):
 * troca do autenticador sem desligar o 2FA.
 */
export default async function SetupTwoFactorPage({ searchParams }: { searchParams: Promise<{ recuperacao?: string }> }) {
  const session = await getSession();
  if (!session) redirect("/entrar");
  const { recuperacao } = await searchParams;
  const recovering = recuperacao === "1";
  const enabled = Boolean(session.user.twoFactorEnabled);
  if (enabled && !recovering) redirect("/");

  return (
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="2fa-titulo">
        <Brand />
        <h1 id="2fa-titulo" className={styles.title}>
          {enabled ? "Configurar o 2FA de novo" : "Verificação em duas etapas"}
        </h1>
        {enabled ? (
          <>
            <p className={styles.text}>Você entrou com um código de recuperação. Cadastre o app autenticador do celular novo: o 2FA continua ativo durante a troca, e as outras sessões serão encerradas.</p>
            <RotateTwoFactor />
            <a className={styles.link} href="/">
              Agora não
            </a>
          </>
        ) : (
          <SetupTwoFactor />
        )}
      </section>
    </main>
  );
}
