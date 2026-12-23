"use client";

import { useState } from "react";
import { authClient } from "@/app/auth-client";
import { messageFor } from "../brand";
import styles from "../auth.module.css";

export function SignUpForm() {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const password = String(data.get("password"));
    if (password.length < 12) {
      setError(messageFor("PASSWORD_TOO_SHORT"));
      return;
    }
    if (password !== String(data.get("confirm"))) {
      setError("As senhas não são iguais.");
      return;
    }
    setPending(true);
    setError(null);
    const { error: err } = await authClient.signUp.email({
      name: String(data.get("name")),
      email: String(data.get("email")),
      password,
    });
    setPending(false);
    if (err) {
      setError(messageFor(err.code));
      return;
    }
    // 2FA é obrigatório antes de usar o app.
    window.location.href = "/configurar-2fa";
  }

  return (
    <form className={styles.form} method="post" onSubmit={onSubmit} noValidate>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.field}>
        <label className={styles.label} htmlFor="name">
          Nome
        </label>
        <input className={styles.input} id="name" name="name" autoComplete="name" required />
      </div>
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
          autoComplete="new-password"
          minLength={12}
          aria-describedby="password-hint"
          required
        />
        <span id="password-hint" className={styles.hint}>
          Mínimo de 12 caracteres. Senhas que já vazaram são recusadas.
        </span>
      </div>
      <div className={styles.field}>
        <label className={styles.label} htmlFor="confirm">
          Confirmar senha
        </label>
        <input
          className={styles.input}
          id="confirm"
          name="confirm"
          type="password"
          autoComplete="new-password"
          required
        />
      </div>
      <button className={styles.primary} type="submit" disabled={pending}>
        {pending ? "Criando…" : "Criar conta"}
      </button>
    </form>
  );
}
