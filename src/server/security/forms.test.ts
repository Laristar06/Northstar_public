import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Regressão (encontrado no teste de navegador): formulário com onSubmit e sem method,
 * enviado antes da hidratação, cai no GET padrão e coloca a senha na URL e nos logs.
 * Todo <form> controlado por onSubmit precisa de method="post".
 */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".tsx") ? [p] : [];
  });
}

describe("formulários não vazam dados na URL", () => {
  it("todo <form> com onSubmit usa method=post", () => {
    const offenders: string[] = [];
    for (const file of files(path.join(process.cwd(), "src"))) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/<form\b[^>]*>/g)) {
        if (m[0].includes("onSubmit") && !/method="post"/.test(m[0])) offenders.push(`${path.relative(process.cwd(), file)}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("campos de senha só existem em formulários POST ou de Server Action", () => {
    const offenders: string[] = [];
    for (const file of files(path.join(process.cwd(), "src"))) {
      const src = readFileSync(file, "utf8");
      if (!/type="password"/.test(src)) continue;
      // formulário GET explícito com senha é proibido
      if (/<form\b[^>]*method="get"/i.test(src)) offenders.push(path.relative(process.cwd(), file));
    }
    expect(offenders).toEqual([]);
  });
});
