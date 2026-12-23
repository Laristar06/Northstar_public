"use client";

import { useState } from "react";
import { authClient } from "@/app/auth-client";
import { revokeOtherSessionsAction } from "@/app/(app)/actions";
import { messageFor } from "../brand";
import styles from "../auth.module.css";

type Step =
  | { kind: "password" }
  | { kind: "scan"; totpURI: string; secret: string; backupCodes: string[] }
  | { kind: "codes"; backupCodes: string[] };

function secretFrom(totpURI: string): string {
  const secret = new URL(totpURI).searchParams.get("secret") ?? "";
  return secret.replace(/(.{4})/g, "$1 ").trim();
}

/**
 * PRIMEIRA ativação do TOTP — confirma com um código do app e mostra os códigos
 * de recuperação. A troca de autenticador (2FA já ativo) NÃO passa por aqui: usa a troca
 * no servidor, que nunca desliga o 2FA (correção da auditoria nº 1).
 * Sem QR code para não adicionar dependência: no celular, o link abre o app
 * autenticador; no computador, a chave é digitada no app.
 */
export function SetupTwoFactor() {
  const [step, setStep] = useState<Step>({ kind: "password" });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);

  async function onPassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get("password"));
    setPending(true);
    setError(null);
    const { data, error: err } = await authClient.twoFactor.enable({ password, method: "totp" });
    setPending(false);
    if (err || !data || data.method !== "totp") {
      setError(messageFor(err?.code, "Senha incorreta."));
      return;
    }
    setStep({ kind: "scan", totpURI: data.totpURI, secret: secretFrom(data.totpURI), backupCodes: data.backupCodes });
  }

  async function onVerify(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step.kind !== "scan") return;
    const code = String(new FormData(event.currentTarget).get("code")).replace(/\s/g, "");
    setPending(true);
    setError(null);
    const { error: err } = await authClient.twoFactor.verifyTotp({ code });
    setPending(false);
    if (err) {
      setError(messageFor(err.code, messageFor("INVALID_CODE")));
      return;
    }
    setStep({ kind: "codes", backupCodes: step.backupCodes });
  }

  if (step.kind === "password") {
    return (
      <form className={styles.form} method="post" onSubmit={onPassword} noValidate>
        <p className={styles.text}>
          Além da senha, o Northstar vai pedir um código do seu app autenticador sempre que você entrar
          em um dispositivo novo. Para começar, confirme sua senha.
        </p>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <div className={styles.field}>
          <label className={styles.label} htmlFor="password">
            Senha
          </label>
          <input
            className={styles.input}
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        </div>
        <button className={styles.primary} type="submit" disabled={pending}>
          {pending ? "Preparando…" : "Continuar"}
        </button>
      </form>
    );
  }

  if (step.kind === "scan") {
    return (
      <form className={styles.form} method="post" onSubmit={onVerify} noValidate>
        <ol className={styles.steps}>
          <li>
            No celular: <a href={step.totpURI}>abrir no app autenticador</a>.
          </li>
          <li>Ou, no app, escolha “inserir chave” e digite:</li>
        </ol>
        <div className={styles.secret} aria-label="Chave secreta">
          {step.secret}
        </div>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <div className={styles.field}>
          <label className={styles.label} htmlFor="code">
            Código de 6 dígitos que o app mostra
          </label>
          <input
            className={styles.code}
            id="code"
            name="code"
            autoComplete="one-time-code"
            inputMode="numeric"
            maxLength={6}
            required
          />
        </div>
        <button className={styles.primary} type="submit" disabled={pending}>
          {pending ? "Verificando…" : "Ativar"}
        </button>
      </form>
    );
  }

  return (
    <div className={styles.form}>
      <p className={styles.text}>
        Guarde estes códigos de recuperação no seu gerenciador de senhas. Se perder o celular, cada um
        deles permite entrar <strong>uma vez</strong>. Eles não serão mostrados de novo.
      </p>
      <ul className={styles.codes} aria-label="Códigos de recuperação">
        {step.backupCodes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <button
        className={styles.secondary}
        type="button"
        onClick={() => navigator.clipboard.writeText(step.backupCodes.join("\n"))}
      >
        Copiar códigos
      </button>
      <label className={styles.check}>
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        Guardei os códigos em um lugar seguro
      </label>
      <button
        className={styles.primary}
        type="button"
        disabled={!saved}
        onClick={async () => {
          // sessões abertas antes do 2FA (só com senha) deixam de valer (auditoria nº 2)
          await revokeOtherSessionsAction(null);
          window.location.href = "/";
        }}
      >
        Concluir
      </button>
    </div>
  );
}
