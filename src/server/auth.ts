import "server-only";
import { createAuth } from "./auth-config";
import { db } from "@/infra/db/client";

let instance: Promise<ReturnType<typeof createAuth>> | undefined;

/** Instância única do Better Auth sobre o banco da aplicação. */
export function auth() {
  instance ??= db().then((database) => createAuth(database));
  return instance;
}
