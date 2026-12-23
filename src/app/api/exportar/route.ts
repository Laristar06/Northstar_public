import { headers } from "next/headers";
import { db } from "@/infra/db/client";
import { auth } from "@/server/auth";
import { exportData } from "@/server/finance/export";
import { today } from "@/domain/dates/dates";

/** Exportação manual: só para a dona autenticada com 2FA. */
export async function GET() {
  const session = await (await auth()).api.getSession({ headers: await headers() });
  if (!session || !session.user.twoFactorEnabled) return new Response("Não autorizado", { status: 401 });
  const data = await exportData({ db: await db(), ownerId: session.user.id });
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="northstar-${today()}.json"`,
      "cache-control": "no-store",
    },
  });
}
