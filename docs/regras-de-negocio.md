# Regras de negócio

Os códigos `RN` e `T` aparecem nos comentários e nos nomes dos testes. Todos os valores são fictícios.

| Regra | Resumo |
|---|---|
| **RN-01 Princípios** | (1) A despesa é a sua parte, não o valor pago. (2) Transferência, fatura e acerto não são receita nem despesa. (3) Cada evento é contado uma vez. (4) O valor real substitui o previsto. |
| **RN-02 Duas datas** | A competência define o ciclo da despesa. O caixa define quando o dinheiro se move. |
| **RN-03 Ciclos** | Vão do dia 10 ao dia 9. Fechar congela valores e datas; reabrir é explícito e fica na auditoria. |
| **RN-04 Dias úteis** | Salário em dia não útil é antecipado. O fechamento da fatura é calculado a partir do vencimento. A fatura importada prevalece. |
| **RN-05 Cartões** | A compra cai na primeira fatura ainda aberta; no dia do fechamento, vai para a seguinte. Pagar a fatura é transferência. |
| **RN-06 Transferências** | São uma única movimentação, com origem e destino. |
| **RN-07 Recorrências** | (1) Geram previstos até o horizonte. (2) As variáveis usam a média dos 3 últimos valores. (3) São confirmadas pela importação ou à mão. (4) As atrasadas continuam descontando. (5) Diferença acima de 20% vai para revisão. (6) Mudanças só afetam o futuro. |
| **RN-08 Estornos** | Reduzem a despesa original no ciclo em que acontecem, até o valor da compra. Em compra parcelada, cancelam as parcelas futuras. |
| **RN-09 Caixa de terceiro** | Dinheiro de um familiar que só passa pela sua conta não é receita. O que sobra no fim do dia vira "Ajuda familiar". |
| **RN-10 Acertos** | Despesas divididas geram um valor a acertar, item a item ou pelo líquido do ciclo. |
| **RN-11 Livre para gastar** | Saldo das contas − envelopes − caixa de terceiro − compromissos até o fim do ciclo. Valores a receber não entram. |
| **RN-12 Envelopes** | Valor reservado por ciclo. A sobra acumula. |
| **RN-13 Importação** | (1) O mesmo arquivo não entra duas vezes. (2) Nem a mesma linha. (3) Ordem: transferência, fatura, previsto, manual, novo. (4) Tolerância de 3 dias para manuais e 5 para previstos. (5) Data e valor do banco prevalecem. (6) Caso ambíguo vai para revisão. |
| **RN-14 Reserva** | A meta é um número de meses de custo essencial. O rendimento é o saldo real menos os aportes líquidos. |
| **RN-15 Alterações** | Em ciclo fechado, só categoria e descrição mudam. |

## Cenários de teste

| # | Cenário | Resultado |
|---|---|---|
| T1 | Compra no cartão antes do fechamento | Despesa no ciclo atual e saída de caixa no pagamento da fatura |
| T2 | Compra no dia do fechamento | Vai para a fatura seguinte |
| T3 | Transferência importada pelos dois bancos | Uma única transferência |
| T4 | Pagamento de fatura importado | Não vira despesa |
| T5 | Familiar envia R$ 1.700 e R$ 1.250 são pagos em nome dele | R$ 400 de receita na entrada e R$ 50 de sobra no fim do dia |
| T6 | 10× R$ 100, divididos, no cartão do parceiro | Por parcela: R$ 50 de despesa e R$ 50 devidos |
| T7 | Estorno de compra parcelada | Parcelas futuras canceladas e as cobradas viram crédito |
| T8 | Previsto de R$ 145 e real de R$ 190 | Vai para revisão |
| T9 | Dia 10 cai num sábado | Salário na sexta, contado no ciclo que começa no dia 10 |
| T10 | Lançamento manual seguido da importação | Uma movimentação só |
