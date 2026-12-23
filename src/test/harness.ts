import { base32 } from "@better-auth/utils/base32";
import { createOTP } from "@better-auth/utils/otp";
import { openPglite } from "@/infra/db/pglite";
import type { Db } from "@/infra/db/client";
import { createAuth, type Auth } from "@/server/auth-config";

/**
 * Infra dos testes de integração: Postgres real (PGlite em memória) com as migrações
 * versionadas, Better Auth de verdade e um cliente HTTP com "pote" de cookies.
 */
export const BASE_URL = "http://localhost:3000";
export const PASSWORD = "senha-de-teste-bem-longa-123";

export async function testDb(): Promise<Db> {
  return openPglite();
}

export function testAuth(db: Db, allowSignup = true): Auth {
  return createAuth(db, {
    baseURL: BASE_URL,
    secret: "segredo-de-teste-com-mais-de-32-caracteres-123",
    allowSignup,
    checkPwned: false,
    nextCookies: false,
    singleOwner: false,
  });
}

export class Browser {
  private jar = new Map<string, string>();

  private static next = 1;
  private ip = `10.0.${Math.floor(Browser.next / 250)}.${(Browser.next++ % 250) + 1}`;

  constructor(private auth: Auth) {}

  headers(): Headers {
    const h = new Headers({ origin: BASE_URL, "x-real-ip": this.ip });
    if (this.jar.size) h.set("cookie", [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "));
    return h;
  }

  async request(path: string, body?: unknown, method = body === undefined ? "GET" : "POST") {
    const h = this.headers();
    if (body !== undefined) h.set("content-type", "application/json");
    const res = await this.auth.handler(
      new Request(`${BASE_URL}/api/auth${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }),
    );
    for (const raw of res.headers.getSetCookie()) {
      const [pair, ...attrs] = raw.split(";");
      const idx = pair!.indexOf("=");
      const name = pair!.slice(0, idx).trim();
      const value = pair!.slice(idx + 1).trim();
      const expired = attrs.some((a) => /max-age=0/i.test(a.trim())) || value === "";
      if (expired) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json: json as Record<string, unknown> | null };
  }

  cookie(name: string): string | undefined {
    return [...this.jar].find(([k]) => k.includes(name))?.[1];
  }

  /** Mantém só os cookies cujo nome contém `fragment` (ex.: só o "trust device"). */
  keepOnly(fragment: string) {
    for (const k of [...this.jar.keys()]) if (!k.includes(fragment)) this.jar.delete(k);
  }

  async session() {
    const r = await this.request("/get-session");
    return r.json as { user: { id: string; email: string; twoFactorEnabled: boolean }; session: { token: string } } | null;
  }
}

export function totpFromUri(uri: string): Promise<string> {
  const secret = new URL(uri).searchParams.get("secret")!;
  return createOTP(base32.decode(secret), { digits: 6 }).totp();
}

/** Cria a conta, ativa o 2FA e devolve o navegador logado + dados do 2FA. */
export async function enrolledUser(auth: Auth, email = "dona@example.com") {
  const b = new Browser(auth);
  const signUp = await b.request("/sign-up/email", { email, password: PASSWORD, name: "Dona" });
  if (signUp.status !== 200) throw new Error(`cadastro falhou: ${JSON.stringify(signUp.json)}`);
  const enable = await b.request("/two-factor/enable", { password: PASSWORD });
  const totpURI = String(enable.json?.totpURI);
  const backupCodes = enable.json?.backupCodes as string[];
  const verify = await b.request("/two-factor/verify-totp", { code: await totpFromUri(totpURI) });
  if (verify.status !== 200) throw new Error(`verify falhou: ${JSON.stringify(verify.json)}`);
  const s = await b.session();
  return { browser: b, totpURI, backupCodes, user: s!.user, email };
}
