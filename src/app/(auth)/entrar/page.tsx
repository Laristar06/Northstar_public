import { connection } from "next/server";
import { Brand } from "../brand";
import styles from "../auth.module.css";
import { SignInForm } from "./sign-in-form";

export const metadata = { title: "Entrar · Northstar" };

export default async function SignInPage() {
  await connection();
  return (
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="entrar-titulo">
        <Brand />
        <h1 id="entrar-titulo" className={styles.title}>
          Entrar
        </h1>
        <SignInForm />
      </section>
    </main>
  );
}
