import { randomUUID } from "node:crypto";
import type { Db } from "@/infra/db/client";
import { user } from "@/infra/db/schema";
import { createBankAccount, createCard } from "@/server/finance/accounts";
import { ensureSetup } from "@/server/finance/setup";
import { categoriesTree } from "@/server/finance/queries";
import type { Ctx } from "@/server/finance/ctx";

/** Uma "dona" de teste com o plano de contas, contas e cartões (dados fictícios). */
export async function owner(db: Db, today = "2026-11-25") {
  const id = randomUUID();
  await db.insert(user).values({ id, name: "Dona", email: `${id}@example.com`, twoFactorEnabled: true });
  const ctx: Ctx = { db, ownerId: id, today };
  await ensureSetup(ctx, { relativeIncomeCents: 40000 });
  const principal = await createBankAccount(ctx, { name: "Banco Principal", institution: "Banco Principal", subtype: "bank", openingCents: 300000, openingDate: "2026-11-01" });
  const nubank = await createBankAccount(ctx, { name: "Nubank", institution: "Nubank", subtype: "bank", openingCents: 100000, openingDate: "2026-11-01" });
  const reserva = await createBankAccount(ctx, { name: "Reserva", institution: "Nubank", subtype: "investment", openingCents: 1000000, openingDate: "2026-11-01" });
  const cardB = await createCard(ctx, {
    name: "Cartão Principal",
    paymentAccountId: principal.id,
    dueDay: 15,
    closingOffset: 7,
    closingOffsetUnit: "business_days",
    plannedPaymentRule: "on_payday",
    openingDate: "2026-11-01",
  });
  const cardN = await createCard(ctx, { name: "Cartão Nubank", paymentAccountId: nubank.id, dueDay: 16, closingOffset: 7, closingOffsetUnit: "calendar_days", openingDate: "2026-11-01" });
  const tree = await categoriesTree(ctx);
  const sub = (parent: string, name: string) => tree.find((p) => p.name === parent)!.subs.find((s) => s.name === name)!.id;
  return {
    ctx,
    at: (today: string): Ctx => ({ ...ctx, today }),
    accounts: { principal: principal.id, nubank: nubank.id, reserva: reserva.id, cardB: cardB.id, cardN: cardN.id },
    cat: {
      mercado: sub("Alimentação", "Mercado"),
      agua: sub("Moradia", "Água"),
      energia: sub("Moradia", "Energia"),
      aluguel: sub("Moradia", "Aluguel"),
      convenio: sub("Saúde", "Convênio"),
      casa: sub("Casa", "Geral"),
      racao: sub("Pets", "Ração"),
      salario: sub("Receitas", "Salário"),
      ajuda: sub("Receitas", "Ajuda familiar"),
      outrosReceitas: sub("Receitas", "Outras receitas"),
      aClassificar: sub("Outros", "A classificar"),
    },
  };
}
