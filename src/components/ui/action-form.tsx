"use client";

import { useActionState, useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";
import type { ActionState } from "@/app/(app)/actions";
import styles from "./ui.module.css";

type Action = (state: ActionState, form: FormData) => Promise<ActionState>;

/**
 * Formulário ligado a uma Server Action, com retorno visível (sucesso/erro) e
 * anúncio para leitores de tela. `resetOnSuccess` limpa os campos depois de salvar.
 */
export function ActionForm({
  action,
  children,
  className,
  resetOnSuccess = false,
  onResult,
}: {
  action: Action;
  children: React.ReactNode;
  className?: string;
  resetOnSuccess?: boolean;
  onResult?: (state: ActionState) => void;
}) {
  const [state, formAction] = useActionState(action, null);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok && resetOnSuccess) ref.current?.reset();
    if (state) onResult?.(state);
  }, [state, resetOnSuccess, onResult]);
  return (
    <form ref={ref} action={formAction} className={className ?? styles.form}>
      {children}
      <div aria-live="polite">
        {state?.error && (
          <p className={styles.error} role="alert">
            {state.error}
          </p>
        )}
        {state?.ok && state.message && <p className={styles.message}>{state.message}</p>}
      </div>
    </form>
  );
}

export function Submit({ children, variant = "primary", pendingText = "Salvando…" }: { children: React.ReactNode; variant?: "primary" | "button" | "danger" | "ghost"; pendingText?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={styles[variant]} disabled={pending}>
      {pending ? pendingText : children}
    </button>
  );
}
