import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "./auth";

/** Sessão atual ou null. */
export async function getSession() {
  // `headers()` primeiro: marca a rota como dinâmica antes de tocar no banco.
  const requestHeaders = await headers();
  return (await auth()).api.getSession({ headers: requestHeaders });
}

/**
 * Exige usuária autenticada E com 2FA ativo. Toda página do app e todo
 * caso de uso chamam esta função; o `id` retornado é o `owner_id` das consultas.
 */
export async function requireUser() {
  const session = await getSession();
  if (!session) redirect("/entrar");
  if (!session.user.twoFactorEnabled) redirect("/configurar-2fa");
  return session.user;
}
