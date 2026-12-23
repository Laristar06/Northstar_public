import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { haveIBeenPwned } from "better-auth/plugins/haveibeenpwned";
import { twoFactor } from "better-auth/plugins/two-factor";
import { sql } from "drizzle-orm";
import type { Db } from "@/infra/db/client";
import * as schema from "@/infra/db/schema";

const DAY = 60 * 60 * 24;
const STRICT = { window: 15 * 60, max: 5 };

/**
 * Rotas do Better Auth expostas por HTTP: só as que o navegador usa.
 * Tudo o mais (sessões, troca do 2FA, exportação) passa por casos de uso no servidor,
 * que chamam `auth.api` diretamente (auditoria nº 1, unidade adiada "inventário de rotas").
 */
export const PUBLIC_AUTH_PATHS = [
  "/sign-in/email",
  "/sign-up/email",
  "/sign-out",
  "/get-session",
  "/two-factor/enable",
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
] as const;

const DISABLED_PATHS = [
  "/account-info",
  "/change-email",
  "/change-password",
  "/delete-user",
  "/delete-user/callback",
  "/get-access-token",
  "/link-social",
  "/list-accounts",
  "/list-sessions",
  "/refresh-token",
  "/request-password-reset",
  "/reset-password",
  "/revoke-other-sessions",
  "/revoke-session",
  "/revoke-sessions",
  "/send-verification-email",
  "/sign-in/social",
  "/two-factor/disable",
  "/two-factor/generate-backup-codes",
  "/two-factor/get-totp-uri",
  "/two-factor/send-otp",
  "/two-factor/verify-otp",
  "/unlink-account",
  "/update-session",
  "/update-user",
  "/verify-email",
  "/verify-password",
];

export type AuthOptions = { allowSignup?: boolean; baseURL?: string; secret?: string; checkPwned?: boolean; nextCookies?: boolean; singleOwner?: boolean };

/**
 * Autenticação + reforços da auditoria nº 1.
 * - E-mail e senha (12–128), senhas vazadas recusadas (HIBP, só prefixo do hash).
 * - Cadastro FECHADO por padrão (ALLOW_SIGNUP=true só para criar a conta).
 * - 2FA TOTP + códigos de recuperação; dispositivo confiável por 30 dias; bloqueio após 5 erros.
 * - Sessão: 30 dias sem uso, renovada diariamente. Cookies Secure em produção.
 * - Limite de tentativas no banco, por IP do cliente informado pela Vercel (x-real-ip).
 */
export function createAuth(database: Db, options: AuthOptions = {}) {
  const baseURL = options.baseURL ?? process.env.BETTER_AUTH_URL;
  const production = process.env.NODE_ENV === "production";
  if (production && !baseURL?.startsWith("https://")) {
    throw new Error("BETTER_AUTH_URL deve ser https:// em produção");
  }
  const allowSignup = options.allowSignup ?? process.env.ALLOW_SIGNUP === "true";
  // App de uma dona só (até a V2): mesmo com ALLOW_SIGNUP esquecido, uma 2ª conta é recusada.
  const singleOwner = options.singleOwner ?? true;
  return betterAuth({
    appName: "Northstar",
    baseURL,
    secret: options.secret,
    database: drizzleAdapter(database, {
      provider: "pg",
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        twoFactor: schema.twoFactor,
        rateLimit: schema.rateLimit,
      },
    }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: !allowSignup,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      autoSignIn: true,
      revokeSessionsOnPasswordReset: true,
    },
    session: { expiresIn: 30 * DAY, updateAge: 1 * DAY },
    databaseHooks: {
      user: {
        create: {
          before: async (data) => {
            if (!singleOwner) return { data };
            const [row] = await database.select({ n: sql<number>`count(*)::int` }).from(schema.user);
            return (row?.n ?? 0) > 0 ? false : { data };
          },
        },
      },
    },
    disabledPaths: DISABLED_PATHS,
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 60,
      customRules: {
        "/sign-in/email": STRICT,
        "/two-factor/verify-totp": STRICT,
        "/two-factor/verify-backup-code": STRICT,
        "/two-factor/enable": STRICT,
        "/sign-up/email": { window: 60 * 60, max: 3 },
      },
    },
    advanced: {
      useSecureCookies: production,
      // Explícito: a biblioteca desliga a checagem de origem quando detecta ambiente de teste.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      ipAddress: { ipAddressHeaders: ["x-real-ip"] },
    },
    telemetry: { enabled: false },
    plugins: [
      twoFactor({
        issuer: "Northstar",
        trustDeviceMaxAge: 30 * DAY,
        accountLockout: { enabled: true, maxFailedAttempts: 5, durationSeconds: 15 * 60 },
      }),
      ...(options.checkPwned === false ? [] : [haveIBeenPwned()]),
      ...(options.nextCookies === false ? [] : [nextCookies()]),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
