import { connection } from "next/server";
import { Brand } from "../brand";
import styles from "../auth.module.css";
import { SignUpForm } from "./sign-up-form";

export const metadata = { title: "Criar conta · Northstar" };

export default async function SignUpPage() {
  await connection();
  const open = process.env.ALLOW_SIGNUP === "true";
  return (
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="cadastro-titulo">
        <Brand />
        <h1 id="cadastro-titulo" className={styles.title}>
          Criar conta
        </h1>
        {open ? (
          <SignUpForm />
        ) : (
          <p className={styles.text}>
            O cadastro está fechado. O Northstar é de uso pessoal.{" "}
            <a href="/entrar">Entrar</a>
          </p>
        )}
      </section>
    </main>
  );
}
