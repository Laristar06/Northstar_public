# Arquitetura

## Camadas

```
┌──────────────────────────────────────────────────────┐
│ UI: Server e Client Components                       │  src/app, src/components
├──────────────────────────────────────────────────────┤
│ Casos de uso: validação, autorização, transação      │  src/server
├──────────────────────────────────────────────────────┤
│ Domínio: TypeScript puro, sem I/O                    │  src/domain
├──────────────────────────────────────────────────────┤
│ Infraestrutura: schema, migrações e conexão          │  src/infra
└──────────────────────────────────────────────────────┘
```

- **O domínio não importa nada de Next, React ou Drizzle.** Recebe dados e devolve resultados, o que permite testar as regras sem banco.
- **Toda alteração passa por um caso de uso**, que valida a entrada com Zod, filtra pelo dono (`owner_id`), executa em transação e registra auditoria quando se aplica.
- **Não há API pública.** A interface usa Server Actions, e as poucas rotas HTTP são de autenticação, exportação e rotina diária.

## Modelo de dados: partidas dobradas

Cada evento (`entry`) gera lançamentos (`posting`) que somam zero entre contas internas. Bancos, cartões, categorias e acertos com outras pessoas são todos contas.

| Evento | Lançamentos |
|---|---|
| Água de R$ 90,01 dividida, paga por você | Água **+45,01** · Acerto com o parceiro **+45,00** · Banco **−90,01** |
| Parceiro devolve a parte dele | Banco **+45,00** · Acerto com o parceiro **−45,00** |
| Pagamento de fatura | Cartão **+980,00** · Banco **−980,00** |

Por que esse modelo:
- **O saldo de qualquer conta é uma soma**, sem valores guardados que possam divergir.
- **Transferência e pagamento de fatura não viram despesa**, porque não tocam em nenhuma categoria.
- **O banco recusa erros:** um trigger adiado confere a soma no commit, e outros bloqueiam alterações em ciclos fechados e lançamentos com dono inconsistente.

O custo é um modelo mais abstrato que uma tabela única de transações. A interface esconde isso: ninguém vê débito e crédito.

## Decisões e trade-offs

| Decisão | Motivo | Custo aceito |
|---|---|---|
| Centavos inteiros | Evita erro de ponto flutuante | Conversão na entrada e na exibição |
| Datas como `YYYY-MM-DD` | Regras de vencimento não dependem de fuso | "Hoje" precisa ser calculado em America/Sao_Paulo |
| Neon | Postgres gratuito que escala a zero | Cerca de 1 s no primeiro acesso |
| Drizzle | SQL tipado e migrações versionadas | Menos abstração que um ORM maior |
| Better Auth | 2FA, sessões revogáveis e limite de tentativas prontos | Biblioteca mais nova |
| PGlite nos testes | Testa triggers e transações de verdade, sem Docker | Testes mais lentos que mocks |

## Segurança

- **Acesso:** senha de 12 caracteres ou mais, 2FA obrigatório e bloqueio após erros seguidos.
- **Cadastro:** fechado por padrão e limitado a uma conta.
- **Rotas de autenticação:** só as que o navegador usa ficam expostas; as demais são desativadas.
- **Navegador:** CSP com nonce, HSTS, `X-Frame-Options` e checagem de origem.
- **Extratos:** processados em memória, com limite de tamanho. O arquivo original não é armazenado.
- **Isolamento:** filtro por `owner_id` nos casos de uso, com testes que tentam acessar dados de outro usuário.

## Rotinas

| Rotina | Onde | Observação |
|---|---|---|
| Diária | Vercel Cron | Idempotente; se falhar, é refeita quando o app é aberto |
| Backup semanal | GitHub Actions | `pg_dump` criptografado com age e enviado a um repositório privado |
| CI | GitHub Actions | Tipos, testes e build |
