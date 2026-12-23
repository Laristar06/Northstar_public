import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/infra/db/client";
import { session, user } from "@/infra/db/schema";
import { Browser, enrolledUser, PASSWORD, testAuth, testDb, totpFromUri } from "@/test/harness";
import { completeRotation, RotationError, startRotation } from "./two-factor-rotation";
import { allowAttempt } from "./limit";
import { createAuth } from "@/server/auth-config";

/**
 * Testes de segurança da autenticação contra um Postgres real (PGlite) e o Better Auth real.
 * Reproduzem os dois achados da auditoria nº 1 e confirmam a correção.
 */
let db: Db;

beforeAll(async () => {
  db = await testDb();
});

describe("cadastro e login", () => {
  it("cadastro fechado no servidor quando ALLOW_SIGNUP não está ativo", async () => {
    const closed = new Browser(testAuth(db, false));
    const r = await closed.request("/sign-up/email", { email: "intrusa@example.com", password: PASSWORD, name: "X" });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(await db.select().from(user).where(eq(user.email, "intrusa@example.com"))).toHaveLength(0);
  });

  it("senha curta é recusada", async () => {
    const b = new Browser(testAuth(db));
    const r = await b.request("/sign-up/email", { email: "curta@example.com", password: "curta", name: "X" });
    expect(r.status).toBe(400);
  });

  it("com 2FA ativo, a senha sozinha não abre sessão", async () => {
    const auth = testAuth(db);
    const { email } = await enrolledUser(auth, "login@example.com");
    const other = new Browser(auth);
    const r = await other.request("/sign-in/email", { email, password: PASSWORD });
    expect(r.json?.twoFactorRedirect).toBe(true);
    expect(await other.session()).toBeNull();
  });

  it("rotas não usadas respondem 404 (inventário de rotas)", async () => {
    const auth = testAuth(db);
    const { browser } = await enrolledUser(auth, "rotas@example.com");
    for (const path of ["/two-factor/disable", "/update-user", "/list-sessions", "/change-password", "/two-factor/get-totp-uri", "/delete-user", "/verify-password"]) {
      const r = await browser.request(path, { password: PASSWORD });
      expect(r.status, path).toBe(404);
    }
  });

  it("requisição de outra origem é recusada (CSRF)", async () => {
    const auth = testAuth(db);
    const res = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/email", {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/json", cookie: "x=1" },
        body: JSON.stringify({ email: "login@example.com", password: PASSWORD }),
      }),
    );
    expect(res.status).toBe(403);
  });

  it("limite de tentativas no login (5 em 15 min por IP)", async () => {
    const auth = testAuth(db);
    const b = new Browser(auth);
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await b.request("/sign-in/email", { email: "ninguem@example.com", password: "errada-errada-123" })).status);
    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(5)).toEqual([429, 429]);
  });
});

describe("troca do autenticador (correções da auditoria nº 1)", () => {
  it("recovery-disables-before-reenroll: durante a troca o 2FA continua exigido", async () => {
    const auth = testAuth(db);
    const { browser, backupCodes, email, user: u, totpURI } = await enrolledUser(auth, "troca1@example.com");
    // celular perdido: entra com um código de recuperação em outro navegador
    const recover = new Browser(auth);
    expect((await recover.request("/sign-in/email", { email, password: PASSWORD })).json?.twoFactorRedirect).toBe(true);
    expect((await recover.request("/two-factor/verify-backup-code", { code: backupCodes[0] })).status).toBe(200);
    // passo 1 da troca e ABANDONO (fecha a aba)
    await startRotation({ db, auth }, u, recover.headers(), PASSWORD, new Date());
    const [row] = await db.select().from(user).where(eq(user.id, u.id));
    expect(row!.twoFactorEnabled).toBe(true);
    // quem sabe a senha continua precisando do segundo fator
    const attacker = new Browser(auth);
    expect((await attacker.request("/sign-in/email", { email, password: PASSWORD })).json?.twoFactorRedirect).toBe(true);
    expect(await attacker.session()).toBeNull();
    // e não consegue "reconfigurar" pela API
    expect((await attacker.request("/two-factor/disable", { password: PASSWORD })).status).toBe(404);
    // o autenticador antigo segue valendo até a troca ser concluída
    expect((await attacker.request("/two-factor/verify-totp", { code: await totpFromUri(totpURI) })).status).toBe(200);
    void browser;
  });

  it("senha errada, código errado e limite de tentativas", async () => {
    const auth = testAuth(db);
    const { browser, user: u } = await enrolledUser(auth, "troca2@example.com");
    await expect(startRotation({ db, auth }, u, browser.headers(), "senha-errada-12345", new Date())).rejects.toMatchObject({ code: "INVALID_PASSWORD" });
    await startRotation({ db, auth }, u, browser.headers(), PASSWORD, new Date());
    const token = (await browser.session())!.session.token;
    for (let i = 0; i < 5; i++) await expect(completeRotation({ db, auth }, u, token, "000000")).rejects.toBeInstanceOf(RotationError);
    await expect(completeRotation({ db, auth }, u, token, "000000")).rejects.toMatchObject({ code: "TOO_MANY_ATTEMPTS" });
  });

  it("rotation-keeps-other-sessions-and-trusted-devices: a troca revoga as outras sessões e dispositivos confiáveis", async () => {
    const auth = testAuth(db);
    const { browser: phone, email, user: u, totpURI: oldUri, backupCodes } = await enrolledUser(auth, "troca3@example.com");
    // o "celular" também é um dispositivo confiável
    const trusted = new Browser(auth);
    await trusted.request("/sign-in/email", { email, password: PASSWORD });
    expect((await trusted.request("/two-factor/verify-totp", { code: await totpFromUri(oldUri), trustDevice: true })).status).toBe(200);
    expect(trusted.cookie("trust_device")).toBeTruthy();
    // em outro navegador: código de recuperação + troca completa
    const laptop = new Browser(auth);
    await laptop.request("/sign-in/email", { email, password: PASSWORD });
    await laptop.request("/two-factor/verify-backup-code", { code: backupCodes[1] });
    const { totpURI: newUri } = await startRotation({ db, auth }, u, laptop.headers(), PASSWORD, new Date());
    const keep = (await laptop.session())!.session.token;
    const { backupCodes: fresh } = await completeRotation({ db, auth }, u, keep, await totpFromUri(newUri));
    expect(fresh).toHaveLength(10);
    // só a sessão do laptop sobrevive
    expect(await phone.session()).toBeNull();
    expect(await trusted.session()).toBeNull();
    expect((await laptop.session())?.user.id).toBe(u.id);
    expect(await db.select().from(session).where(eq(session.userId, u.id))).toHaveLength(1);
    // o cookie de dispositivo confiável antigo não dispensa mais o código
    trusted.keepOnly("trust_device");
    expect((await trusted.request("/sign-in/email", { email, password: PASSWORD })).json?.twoFactorRedirect).toBe(true);
    // o segredo antigo não vale mais; o novo vale; códigos de recuperação antigos também não
    const login = new Browser(auth);
    await login.request("/sign-in/email", { email, password: PASSWORD });
    expect((await login.request("/two-factor/verify-totp", { code: await totpFromUri(oldUri) })).status).toBe(401);
    expect((await login.request("/two-factor/verify-backup-code", { code: backupCodes[2] })).status).toBe(401);
    expect((await login.request("/two-factor/verify-totp", { code: await totpFromUri(newUri) })).status).toBe(200);
  });
});

describe("reforços da auditoria nº 2", () => {
  it("app de uma dona só: segunda conta é recusada mesmo com cadastro aberto", async () => {
    const single = await testDb();
    const auth = createAuth(single, { baseURL: "http://localhost:3000", secret: "segredo-de-teste-com-mais-de-32-caracteres-123", allowSignup: true, checkPwned: false, nextCookies: false });
    const b1 = new Browser(auth);
    expect((await b1.request("/sign-up/email", { email: "dona@x.test", password: PASSWORD, name: "Dona" })).status).toBe(200);
    const b2 = new Browser(auth);
    expect((await b2.request("/sign-up/email", { email: "intrusa@x.test", password: PASSWORD, name: "X" })).status).toBeGreaterThanOrEqual(400);
    expect(await single.select().from(user)).toHaveLength(1);
  });

  it("trocar o autenticador exige login recente", async () => {
    const auth = testAuth(db);
    const { browser, user: u } = await enrolledUser(auth, "fresco@example.com");
    const old = new Date(Date.now() - 2 * 60 * 60_000);
    await expect(startRotation({ db, auth }, u, browser.headers(), PASSWORD, old)).rejects.toMatchObject({ code: "STALE_SESSION" });
  });

  it("limite de tentativas nas ações que conferem a senha", async () => {
    const key = `action:${crypto.randomUUID()}:password`;
    const results: boolean[] = [];
    for (let i = 0; i < 7; i++) results.push(await allowAttempt(db, key));
    expect(results).toEqual([true, true, true, true, true, false, false]);
  });
});
