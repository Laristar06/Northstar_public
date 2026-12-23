import { connection } from "next/server";
import { Brand } from "../../brand";
import styles from "../../auth.module.css";
import { TwoFactorForm } from "./two-factor-form";

export const metadata = { title: "Código de verificação · Northstar" };

export default async function TwoFactorPage() {
  await connection();
  return (
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="codigo-titulo">
        <Brand />
        <h1 id="codigo-titulo" className={styles.title}>
          Código de verificação
        </h1>
        <TwoFactorForm />
      </section>
    </main>
  );
}
