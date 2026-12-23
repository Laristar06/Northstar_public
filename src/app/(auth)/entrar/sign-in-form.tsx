"use client";

import { useState } from "react";
import { authClient } from "@/app/auth-client";
import { messageFor } from "../brand";
import styles from "../auth.module.css";

export function SignInForm() {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    const { data: result, error: err } = await authClient.signIn.email({
      email: String(data.get("email")),
      password: String(data.get("password")),
    });
    setPending(false);
    if (err) {
      setError(messageFor(err.code));
      return;
    }
    // Com 2FA ativo em dispositivo novo, o plugin redireciona para /entrar/codigo.
    if (result && !("twoFactorRedirect" in result && result.twoFactorRedirect)) {
      window.location.href = "/";
    }
  }

  return (
    <form className={styles.form} method="post" onSubmit={onSubmit} noValidate>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.field}>
        <label className={styles.label} htmlFor="email">
          E-mail
        </label>
        <input className={styles.input} id="email" name="email" type="email" autoComplete="username" required />
      </div>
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
        {pending ? "Entrando…" : "Entrar"}
      </button>
    </form>
  );
}
