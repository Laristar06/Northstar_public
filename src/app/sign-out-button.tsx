"use client";

import { authClient } from "./auth-client";
import styles from "@/components/ui/ui.module.css";

export function SignOutButton() {
  return (
    <button
      className={styles.button}
      type="button"
      onClick={async () => {
        await authClient.signOut();
        window.location.href = "/entrar";
      }}
    >
      Sair
    </button>
  );
}
