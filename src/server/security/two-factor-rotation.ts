import { createOTP } from "@better-auth/utils/otp";
import { generateRandomString, symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { and, eq, lt, ne, sql } from "drizzle-orm";
import type { Db } from "@/infra/db/client";
import { session, twoFactor, twoFactorRotation, user, verification } from "@/infra/db/schema";
import type { Auth } from "../auth-config";

/**
 * Troca do autenticador sem nunca desligar o 2FA (correção da auditoria nº 1).
 *
 * northstar/two-factor/recovery-disables-before-reenroll:
 *   o segredo novo fica PENDENTE (cifrado, 10 min, 5 tentativas); o antigo continua valendo.
 *   A troca só acontece quando um código do segredo novo é confirmado, numa única transação.
 * northstar/two-factor/rotation-keeps-other-sessions-and-trusted-devices:
 *   na troca, todas as outras sessões e todos os dispositivos confiáveis são revogados,
 *   e os códigos de recuperação são gerados de novo.
 *
 * Usa as mesmas funções do Better Auth (symmetricEncrypt com a chave da instância,
 * createOTP) para manter o formato compatível; coberto por testes de integração.
 */
export class RotationError extends Error {
  constructor(
    message: string,
    readonly code: "INVALID_PASSWORD" | "NO_PENDING" | "EXPIRED" | "INVALID_CODE" | "TOO_MANY_ATTEMPTS" | "NOT_ENABLED" | "STALE_SESSION",
  ) {
    super(message);
  }
}

const PENDING_MINUTES = 10;
/** Troca do fator exige login recente (auditoria nº 2): uma sessão roubada antiga não basta. */
export const FRESH_SESSION_MINUTES = 30;
const MAX_ATTEMPTS = 5;
const DIGITS = 6;

type Deps = { db: Db; auth: Auth };
type CurrentUser = { id: string; email: string };

async function secretKey(auth: Auth) {
  return (await auth.$context).secretConfig;
}

function generateBackupCodes(): string[] {
  return Array.from({ length: 10 }, () => {
    const code = generateRandomString(10, "a-z", "0-9", "A-Z");
    return `${code.slice(0, 5)}-${code.slice(5)}`;
  });
}

/** Passo 1: confirma a senha e cria o segredo pendente. Devolve o otpauth:// para o app. */
export async function startRotation({ db, auth }: Deps, current: CurrentUser, headers: Headers, password: string, sessionCreatedAt: Date) {
  if (Date.now() - sessionCreatedAt.getTime() > FRESH_SESSION_MINUTES * 60_000) {
    throw new RotationError("Por segurança, saia e entre de novo para trocar o autenticador.", "STALE_SESSION");
  }
  const [row] = await db.select({ enabled: user.twoFactorEnabled }).from(user).where(eq(user.id, current.id));
  if (!row?.enabled) throw new RotationError("O 2FA ainda não está ativo", "NOT_ENABLED");
  try {
    await auth.api.verifyPassword({ body: { password }, headers });
  } catch {
    throw new RotationError("Senha incorreta", "INVALID_PASSWORD");
  }
  const secret = generateRandomString(32);
  const encryptedSecret = await symmetricEncrypt({ key: await secretKey(auth), data: secret });
  const expiresAt = new Date(Date.now() + PENDING_MINUTES * 60_000);
  await db
    .insert(twoFactorRotation)
    .values({ userId: current.id, encryptedSecret, expiresAt, attempts: 0 })
    .onConflictDoUpdate({ target: twoFactorRotation.userId, set: { encryptedSecret, expiresAt, attempts: 0 } });
  return { totpURI: createOTP(secret, { digits: DIGITS }).url("Northstar", current.email) };
}

/**
 * Passo 2: confirma um código do segredo novo e troca tudo de uma vez.
 * `keepSessionToken` é a sessão atual (a única que sobrevive).
 */
export async function completeRotation({ db, auth }: Deps, current: CurrentUser, keepSessionToken: string, code: string) {
  const [pending] = await db.select().from(twoFactorRotation).where(eq(twoFactorRotation.userId, current.id));
  if (!pending) throw new RotationError("Nenhuma troca em andamento", "NO_PENDING");
  if (pending.expiresAt.getTime() < Date.now()) {
    await db.delete(twoFactorRotation).where(eq(twoFactorRotation.userId, current.id));
    throw new RotationError("A troca expirou. Comece de novo.", "EXPIRED");
  }
  const consumed = await db
    .update(twoFactorRotation)
    .set({ attempts: sql`${twoFactorRotation.attempts} + 1` })
    .where(and(eq(twoFactorRotation.userId, current.id), lt(twoFactorRotation.attempts, MAX_ATTEMPTS)))
    .returning({ attempts: twoFactorRotation.attempts });
  if (!consumed.length) {
    await db.delete(twoFactorRotation).where(eq(twoFactorRotation.userId, current.id));
    throw new RotationError("Tentativas demais. Comece de novo.", "TOO_MANY_ATTEMPTS");
  }
  const key = await secretKey(auth);
  const secret = await symmetricDecrypt({ key, data: pending.encryptedSecret });
  const valid = /^\d{6}$/.test(code) && (await createOTP(secret, { digits: DIGITS }).verify(code));
  if (!valid) {
    throw new RotationError("Código inválido", "INVALID_CODE");
  }
  const backupCodes = generateBackupCodes();
  const encryptedCodes = await symmetricEncrypt({ key, data: JSON.stringify(backupCodes) });
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(twoFactor)
      .set({ secret: pending.encryptedSecret, backupCodes: encryptedCodes, verified: true, failedVerificationCount: 0, lockedUntil: null })
      .where(eq(twoFactor.userId, current.id))
      .returning({ id: twoFactor.id });
    if (updated.length !== 1) throw new RotationError("O 2FA ainda não está ativo", "NOT_ENABLED");
    await tx.update(user).set({ twoFactorEnabled: true }).where(eq(user.id, current.id));
    // Revoga todas as outras sessões e todos os dispositivos confiáveis / desafios pendentes.
    await tx.delete(session).where(and(eq(session.userId, current.id), ne(session.token, keepSessionToken)));
    await tx.delete(verification).where(eq(verification.value, current.id));
    await tx.delete(twoFactorRotation).where(eq(twoFactorRotation.userId, current.id));
  });
  return { backupCodes };
}
