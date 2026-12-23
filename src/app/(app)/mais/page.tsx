import Link from "next/link";
import ui from "@/components/ui/ui.module.css";
import { PageHeader } from "@/components/shell/page-header";

export const metadata = { title: "Mais · Northstar" };

/** "Mais" no celular: Contas · Pessoas · Relatórios · Configurações. */
export default function MorePage() {
  const links = [
    ["/contas", "Contas", "Saldos, cartões e faturas, Reserva"],
    ["/pessoas", "Pessoas", "Caixa do familiar e acerto com o parceiro"],
    ["/relatorios", "Relatórios", "Para onde vai o dinheiro, comparação, patrimônio"],
    ["/configuracoes", "Configurações", "Categorias, regras, feriados, segurança, backup"],
  ];
  return (
    <div className={ui.page}>
      <PageHeader title="Mais" />
      <ul className={ui.list}>
        {links.map(([href, title, desc]) => (
          <li key={href} className={ui.item}>
            <div className={ui.itemMain}>
              <Link className={ui.itemTitle} href={href!}>
                {title}
              </Link>
              <span className={ui.itemMeta}>{desc}</span>
            </div>
            <span aria-hidden="true">›</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
