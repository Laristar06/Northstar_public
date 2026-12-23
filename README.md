# ✦ Northstar

Sistema de gestão financeira pessoal que responde a uma pergunta: **quanto eu posso gastar até o próximo salário?**

Em vez de só registrar gastos, o Northstar desconta do saldo o que já está comprometido (faturas, parcelas, contas fixas, envelopes e dinheiro de terceiros) e projeta os próximos ciclos.

**Stack:** Next.js 16 · React 19 · TypeScript · PostgreSQL (Neon) · Drizzle ORM · Better Auth · Zod · Vitest

> Todos os nomes e valores deste repositório são fictícios.

## O que ele faz

- **Livre para gastar:** saldo real menos envelopes, compromissos previstos e dinheiro de terceiros.
- **Ciclos de salário** em vez de mês civil, considerando dias úteis e feriados.
- **Cartões e faturas:** cada compra cai na fatura certa, inclusive as parceladas.
- **Importação de extratos** (OFX e CSV) com conciliação, para não contar a mesma despesa duas vezes.
- **Recorrências e projeção** de saldo nos próximos ciclos.
- **Despesas compartilhadas**, com acerto item a item ou por valor líquido no ciclo.
- **Relatórios**, reserva de emergência e exportação dos dados.

## Destaques técnicos

| Tema | Como foi resolvido | Onde ver |
|---|---|---|
| **Consistência contábil** | Partidas dobradas: todo evento soma zero, garantido por um trigger do Postgres no commit | [`0002_guarantees.sql`](src/infra/db/migrations/0002_guarantees.sql) |
| **Precisão** | Dinheiro em centavos inteiros e datas de negócio sem fuso | [`domain/money`](src/domain/money) · [`domain/dates`](src/domain/dates) |
| **Regras isoladas** | Domínio em TypeScript puro, sem Next, React ou banco | [`src/domain`](src/domain) |
| **Conciliação** | Casa cada linha do extrato com o que já existe; em caso ambíguo, manda para revisão | [`reconcile.ts`](src/domain/import/reconcile.ts) |
| **Concorrência** | Trava por usuário na transação e rotinas idempotentes | [`ctx.ts`](src/server/finance/ctx.ts) |
| **Autenticação** | 2FA obrigatório, códigos de recuperação, limite de tentativas e recusa de senhas vazadas | [`auth-config.ts`](src/server/auth-config.ts) |
| **Segurança web** | CSP com nonce por requisição, sem `unsafe-inline` | [`proxy.ts`](src/proxy.ts) |
| **Cadeia de suprimentos** | Dependências só depois de 7 dias de publicadas e scripts de instalação bloqueados | [`pnpm-workspace.yaml`](pnpm-workspace.yaml) |
| **Backup** | Dump semanal criptografado antes de sair do runner | [`backup.yml`](.github/workflows/backup.yml) |

Leia mais em [Arquitetura](docs/arquitetura.md) e [Regras de negócio](docs/regras-de-negocio.md).

## Testes

São 113 testes, de unidade e de integração. Os de integração usam um Postgres embutido (PGlite) com as migrações reais, incluindo os triggers, e o fluxo completo de login com 2FA.

```bash
pnpm test
pnpm typecheck
```

## Como rodar

Requisitos: Node 24 e pnpm 12.22.0. Não é preciso instalar um banco para testar localmente.

```bash
pnpm install
cp .env.example .env.local
```

No `.env.local`, defina:

```bash
DATABASE_URL=pglite://C:/caminho/fora/do/projeto   # Postgres embutido, só para uso local
BETTER_AUTH_SECRET=...                             # comando para gerar está no arquivo
BETTER_AUTH_URL=http://localhost:3000
ALLOW_SIGNUP=true                                  # remova depois de criar a conta
```

Depois, rode `pnpm dev` e abra `http://localhost:3000/cadastro`.

### Publicar

1. Crie um banco no [Neon](https://neon.com) e rode `pnpm db:migrate` com a `DATABASE_URL` dele no `.env.local`.
2. Importe o repositório na [Vercel](https://vercel.com) e defina `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` (com `https://`) e `CRON_SECRET`.
3. Defina `ALLOW_SIGNUP=true`, crie a sua conta em `/cadastro` e remova a variável em seguida.

Cada instalação atende **uma pessoa**: depois da primeira conta, novos cadastros são recusados.

## Próximos passos

- [ ] Mais de um usuário, com isolamento por RLS no Postgres
- [ ] Solicitações de reembolso entre usuários
- [ ] Dia de início do ciclo configurável (hoje, dia 10)
- [ ] Validar os formatos CSV com mais extratos

## Licença

[MIT](LICENSE)
