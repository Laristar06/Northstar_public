"use client";

import { useState } from "react";
import { ActionForm, Submit } from "@/components/ui/action-form";
import ui from "@/components/ui/ui.module.css";
import { completeRotationAction, regenerateBackupCodesAction, startRotationAction } from "../actions";

/**
 * Trocar o autenticador (celular novo/perdido) SEM desligar o 2FA:
 * o código antigo vale até o novo ser confirmado; na troca, as outras sessões
 * e os dispositivos confiáveis são encerrados (correção da auditoria nº 1).
 */
export function RotateTwoFactor() {
  const [uri, setUri] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  if (codes) return <Codes codes={codes} />;
  if (!uri)
    return (
      <ActionForm
        action={startRotationAction}
        onResult={(s) => {
          const d = s?.data as { totpURI?: string } | undefined;
          if (s?.ok && d?.totpURI) setUri(d.totpURI);
        }}
      >
        <p className={ui.small}>Trocar de celular ou de app autenticador. O código atual continua valendo até você confirmar o novo.</p>
        <div className={ui.inline}>
          <input className={ui.input} name="password" type="password" autoComplete="current-password" placeholder="Senha" aria-label="Senha" required />
          <Submit variant="button">Trocar autenticador</Submit>
        </div>
      </ActionForm>
    );
  const secret = (new URL(uri).searchParams.get("secret") ?? "").replace(/(.{4})/g, "$1 ").trim();
  return (
    <ActionForm
      action={completeRotationAction}
      onResult={(s) => {
        const d = s?.data as { backupCodes?: string[] } | undefined;
        if (s?.ok && d?.backupCodes) setCodes(d.backupCodes);
      }}
    >
      <ol className={ui.small}>
        <li>
          No celular novo: <a href={uri}>abrir no app autenticador</a>.
        </li>
        <li>Ou, no app, escolha “inserir chave” e digite:</li>
      </ol>
      <div className={ui.secret} aria-label="Chave secreta">
        {secret}
      </div>
      <div className={ui.inline}>
        <input className={`${ui.input} num`} name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="Código de 6 dígitos do app novo" aria-label="Código do app novo" required />
        <Submit>Confirmar troca</Submit>
      </div>
      <p className={ui.hint}>Válido por 10 minutos e 5 tentativas.</p>
    </ActionForm>
  );
}

export function BackupCodes() {
  const [codes, setCodes] = useState<string[] | null>(null);
  if (codes) return <Codes codes={codes} />;
  return (
    <ActionForm
      action={regenerateBackupCodesAction}
      onResult={(s) => {
        const d = s?.data as { backupCodes?: string[] } | undefined;
        if (s?.ok && d?.backupCodes) setCodes(d.backupCodes);
      }}
    >
      <p className={ui.small}>Gerar códigos de recuperação novos (os antigos deixam de valer).</p>
      <div className={ui.inline}>
        <input className={ui.input} name="password" type="password" autoComplete="current-password" placeholder="Senha" aria-label="Senha" required />
        <Submit variant="button">Gerar novos códigos</Submit>
      </div>
    </ActionForm>
  );
}

function Codes({ codes }: { codes: string[] }) {
  return (
    <div className={ui.section}>
      <p className={ui.small}>
        Guarde estes códigos no gerenciador de senhas. Cada um permite entrar <strong>uma vez</strong> e eles não serão mostrados de novo.
      </p>
      <ul className={ui.codes} aria-label="Códigos de recuperação">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <button type="button" className={ui.button} onClick={() => navigator.clipboard.writeText(codes.join("\n"))}>
        Copiar códigos
      </button>
    </div>
  );
}
