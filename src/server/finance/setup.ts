import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { ledgerAccount, person, userSettings } from "@/infra/db/schema";
import { lockOwner, type Ctx, type Q } from "./ctx";

/**
 * Configuração inicial: plano de contas com as 11 categorias aprovadas,
 * as subcategorias citadas nos documentos (06 §4 e as de Pets propostas) e "Geral"
 * onde nenhuma foi definida. Tudo editável em Configurações. ✱ = essencial.
 */
type Seed = { name: string; subs: Array<[string, boolean]> };

const EXPENSES: Seed[] = [
  { name: "Moradia", subs: [["Aluguel", true], ["Água", true], ["Energia", true]] },
  { name: "Saúde", subs: [["Convênio", true], ["Geral", false]] },
  { name: "Alimentação", subs: [["Mercado", true], ["Restaurante", false], ["Delivery", false]] },
  { name: "Transporte", subs: [["Geral", false]] },
  { name: "Casa", subs: [["Geral", false]] },
  { name: "Pessoal", subs: [["Geral", false]] },
  { name: "Lazer", subs: [["Geral", false]] },
  { name: "Assinaturas e serviços", subs: [["Geral", false]] },
  { name: "Pets", subs: [["Ração", true], ["Areia", true], ["Veterinário e vacinas", true], ["Petiscos e brinquedos", false], ["Acessórios", false]] },
  { name: "Outros", subs: [["Geral", false], ["A classificar", false]] },
];

export const INCOME_SALARY = "Salário";
export const INCOME_FAMILY = "Ajuda familiar";
export const INCOME_YIELD = "Rendimentos";
export const UNCLASSIFIED = "A classificar";
const INCOMES = [INCOME_SALARY, INCOME_FAMILY, INCOME_YIELD, "Outras receitas"];

export const setupInput = z.object({
  relativeName: z.string().trim().min(1).max(60).default("Familiar"),
  partnerName: z.string().trim().min(1).max(60).default("Parceiro"),
  relativeIncomeCents: z.number().int().min(0).max(100_000_000).default(0),
});

/** Idempotente: só cria o que falta. */
export async function ensureSetup(ctx: Ctx, raw: z.input<typeof setupInput> = {}) {
  const input = setupInput.parse(raw);
  return ctx.db.transaction(async (tx) => {
    await lockOwner(tx, ctx.ownerId);
    const existing = await tx.select({ id: ledgerAccount.id }).from(ledgerAccount).where(eq(ledgerAccount.ownerId, ctx.ownerId)).limit(1);
    await tx
      .insert(userSettings)
      .values({ ownerId: ctx.ownerId, relativeIncomeCents: input.relativeIncomeCents })
      .onConflictDoNothing();
    if (existing.length) return { created: false };
    await seedChart(tx, ctx.ownerId, input.relativeName, input.partnerName);
    return { created: true };
  });
}

async function seedChart(tx: Q, ownerId: string, relativeName: string, partnerName: string) {
  let sort = 0;
  for (const cat of EXPENSES) {
    const [parent] = await tx
      .insert(ledgerAccount)
      .values({ ownerId, kind: "expense", subtype: "category", name: cat.name, sort: sort++ })
      .returning({ id: ledgerAccount.id });
    await tx.insert(ledgerAccount).values(
      cat.subs.map(([name, essential], i) => ({ ownerId, kind: "expense" as const, subtype: "category" as const, name, parentId: parent!.id, isEssential: essential, sort: i })),
    );
  }
  const [incomeParent] = await tx
    .insert(ledgerAccount)
    .values({ ownerId, kind: "income", subtype: "category", name: "Receitas", sort: sort++ })
    .returning({ id: ledgerAccount.id });
  await tx.insert(ledgerAccount).values(INCOMES.map((name, i) => ({ ownerId, kind: "income" as const, subtype: "category" as const, name, parentId: incomeParent!.id, sort: i })));
  await tx.insert(ledgerAccount).values({ ownerId, kind: "equity", subtype: "opening", name: "Saldos iniciais" });

  await tx.insert(person).values({ ownerId, name: "Eu", kind: "self", role: "other" });
  const [relative] = await tx.insert(person).values({ ownerId, name: relativeName, kind: "family", role: "relative" }).returning({ id: person.id });
  const [partner] = await tx.insert(person).values({ ownerId, name: partnerName, kind: "other", role: "partner" }).returning({ id: person.id });
  await tx.insert(ledgerAccount).values([
    { ownerId, kind: "liability", subtype: "third_party_cash", name: `Caixa do ${relativeName.toLowerCase() === "familiar" ? "familiar" : relativeName}`, personId: relative!.id },
    { ownerId, kind: "asset", subtype: "person_balance", name: `Acerto com ${partnerName}`, personId: partner!.id },
  ]);
}

/** Conta de categoria por nome (subcategoria), para casos de uso internos. */
export async function categoryByName(q: Q, ownerId: string, kind: "income" | "expense", name: string) {
  const rows = await q
    .select()
    .from(ledgerAccount)
    .where(and(eq(ledgerAccount.ownerId, ownerId), eq(ledgerAccount.kind, kind), eq(ledgerAccount.subtype, "category"), eq(ledgerAccount.name, name)));
  const sub = rows.find((r) => r.parentId !== null) ?? rows[0];
  if (!sub) throw new Error(`Categoria ausente: ${name}`);
  return sub;
}
