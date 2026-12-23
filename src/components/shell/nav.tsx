"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { Star } from "@/components/star";
import styles from "./shell.module.css";

type Item = { href: string; label: string; icon: React.ReactNode };

const I = {
  home: <path d="M3 10.5 12 3l9 7.5V21H14v-6h-4v6H3z" />,
  list: <path d="M4 6h16M4 12h16M4 18h10" />,
  plan: <path d="M4 19V5m0 14h16M8 15l4-4 3 3 5-6" />,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" />,
  bank: <path d="M3 10h18M5 10v8m4-8v8m6-8v8m4-8v8M3 21h18M12 3l9 5H3z" />,
  people: <path d="M16 19v-1a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v1M10 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm10 9v-1a4 4 0 0 0-3-3.87M16 4.13a3 3 0 0 1 0 5.74" />,
  chart: <path d="M4 20V10m6 10V4m6 16v-7m4 7H2" />,
  gear: <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14.5 3h-5l-.4 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2l.4 2.6h5l.4-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2Z" />,
};

function Icon({ d }: { d: React.ReactNode }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {d}
    </svg>
  );
}

const SECTIONS: Item[] = [
  { href: "/", label: "Início", icon: I.home },
  { href: "/movimentacoes", label: "Movimentações", icon: I.list },
  { href: "/planejamento", label: "Planejamento", icon: I.plan },
  { href: "/contas", label: "Contas", icon: I.bank },
  { href: "/pessoas", label: "Pessoas", icon: I.people },
  { href: "/relatorios", label: "Relatórios", icon: I.chart },
  { href: "/configuracoes", label: "Configurações", icon: I.gear },
];

const MORE = ["/mais", "/contas", "/pessoas", "/relatorios", "/configuracoes"];

function active(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

export function Nav({ reviewCount }: { reviewCount: number }) {
  const pathname = usePathname();
  const router = useRouter();

  // Atalhos no computador: N = novo lançamento, / = busca.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || t?.closest("input, textarea, select, [contenteditable=true]")) return;
      if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        router.push("/movimentacoes/nova");
      } else if (e.key === "/") {
        e.preventDefault();
        router.push("/movimentacoes?foco=busca");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);

  const reviewLabel = reviewCount ? `, ${reviewCount} para revisar` : "";

  return (
    <>
      <nav className={styles.side} aria-label="Seções">
        <Link href="/" className={styles.brand}>
          <Star size={20} /> Northstar
        </Link>
        <Link href="/movimentacoes/nova" className={styles.newButton}>
          ✦ Novo lançamento <span className={styles.kbd}>N</span>
        </Link>
        {SECTIONS.map((s) => (
          <Link key={s.href} href={s.href} className={active(pathname, s.href) ? styles.sideActive : styles.sideLink} aria-current={active(pathname, s.href) ? "page" : undefined}>
            <Icon d={s.icon} />
            {s.label}
            {s.href === "/movimentacoes" && reviewCount > 0 && <span className={styles.dotInline} aria-label={`${reviewCount} para revisar`} />}
          </Link>
        ))}
      </nav>
      <nav className={styles.bottom} aria-label="Seções">
        <Link href="/" className={active(pathname, "/") ? styles.tabActive : styles.tabLink} aria-current={pathname === "/" ? "page" : undefined}>
          <Icon d={I.home} />
          Início
        </Link>
        <Link href="/movimentacoes" className={active(pathname, "/movimentacoes") && pathname !== "/movimentacoes/nova" ? styles.tabActive : styles.tabLink} aria-label={`Movimentações${reviewLabel}`}>
          <Icon d={I.list} />
          Movimentações
          {reviewCount > 0 && <span className={styles.dot} aria-hidden="true" />}
        </Link>
        <Link href="/movimentacoes/nova" className={styles.star} aria-label="Novo lançamento">
          <span className={styles.starInner}>
            <Star size={22} />
          </span>
        </Link>
        <Link href="/planejamento" className={active(pathname, "/planejamento") ? styles.tabActive : styles.tabLink}>
          <Icon d={I.plan} />
          Planejamento
        </Link>
        <Link href="/mais" className={MORE.some((m) => active(pathname, m)) ? styles.tabActive : styles.tabLink}>
          <Icon d={I.more} />
          Mais
        </Link>
      </nav>
    </>
  );
}
