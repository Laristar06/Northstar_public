"use client";

import { useState } from "react";
import { authClient } from "@/app/auth-client";
import { messageFor } from "../../brand";
import styles from "../../auth.module.css";

/** F7: código do app autenticador; perdeu o celular → código de recuperação. */
export function TwoFactorForm() {
  const [mode, setMode] = useState<"totp" | "backup">("totp");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const code = String(data.get("code")).replace(/\s/g, "");
    const trustDevice = data.get("trust") === "on";
    setPending(true);
    setError(null);
    const { error: err } =
      mode === "totp"
        ? await authClient.twoFactor.verifyTotp({ code, trustDevice })
        : await authClient.twoFactor.verifyBackupCode({ code, trustDevice });
    setPending(false);
    if (err) {
      setError(messageFor(err.code, mode === "totp" ? messageFor("INVALID_CODE") : messageFor("INVALID_BACKUP_CODE")));
      return;
    }
    window.location.href = mode === "backup" ? "/configurar-2fa?recuperacao=1" : "/";
  }

  return (
    <form className={styles.form} method="post" onSubmit={onSubmit} noValidate>
      <p className={styles.text}>
        {mode === "totp"
          ? "Digite o código de 6 dígitos do seu app autenticador."
          : "Digite um dos códigos de recuperação que você guardou. Cada código só funciona uma vez."}
      </p>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.field}>
        <label className={styles.label} htmlFor="code">
          {mode === "totp" ? "Código" : "Código de recuperação"}
        </label>
        <input
          className={mode === "totp" ? styles.code : styles.input}
          id="code"
          name="code"
          autoComplete="one-time-code"
          inputMode={mode === "totp" ? "numeric" : "text"}
          maxLength={mode === "totp" ? 6 : 32}
          required
        />
      </div>
      <label className={styles.check}>
        <input type="checkbox" name="trust" defaultChecked />
        Confiar neste dispositivo por 30 dias
      </label>
      <button className={styles.primary} type="submit" disabled={pending}>
        {pending ? "Verificando…" : "Verificar"}
      </button>
      <button
        className={styles.link}
        type="button"
        onClick={() => {
          setMode(mode === "totp" ? "backup" : "totp");
          setError(null);
        }}
      >
        {mode === "totp" ? "Perdi o celular: usar código de recuperação" : "Usar o app autenticador"}
      </button>
    </form>
  );
}
