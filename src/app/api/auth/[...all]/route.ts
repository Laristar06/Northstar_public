import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/server/auth";

// Instância criada na primeira requisição (o build não precisa de DATABASE_URL).
export async function GET(request: Request) {
  return toNextJsHandler(await auth()).GET(request);
}

export async function POST(request: Request) {
  return toNextJsHandler(await auth()).POST(request);
}
