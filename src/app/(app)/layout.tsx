import { Nav } from "@/components/shell/nav";
import styles from "@/components/shell/shell.module.css";
import { appContext } from "@/server/app-context";
import { reviewCount } from "@/server/finance/imports";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await appContext();
  const count = await reviewCount(ctx);
  return (
    <div className={styles.shell}>
      <Nav reviewCount={count} />
      <main className={styles.main} id="conteudo">
        {children}
      </main>
    </div>
  );
}
