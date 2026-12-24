# Q01 — contas, pedidos e réplicas do hub

Na raiz do hub, use `npm run test:gestao-q01` em ambiente isolado.
O [cenário sintético](../tests/integration/helpers/gestao_q01_seed.ts)
separa gestor do cadastro, proprietário do agente e clientes em diferentes estados.

- [V04](../tests/integration/gestao_q01_v04.integration.test.ts) confere um pedido pendente por par, pelo menos um envio capturado, paginação e IDs repetidos. O teste não exige exatamente um e-mail.
- [V05](../tests/integration/gestao_q01_v05.integration.test.ts) confirma que o proprietário pode aprovar e o gestor do cadastro recebe 403 ou 404 ao tentar decidir pelo proprietário. Também cobre token expirado e [barreiras de concorrência](../tests/integration/helpers/gestao_q01_barriers.ts).
- [V22](../tests/integration/gestao_q01_v22.integration.test.ts) verifica revogação no mesmo processo. O caso de dois processos HTTP tem pré-requisitos adicionais.

## Duas réplicas HTTP

Em memória, sem `DATABASE_URL`, a [preparação](../tests/setup/vitest.gestao_q01_env.ts)
usa um valor substituto para validar o ambiente e o caso com réplicas é ignorado.
Para executá-lo, use `CONTAINER_PERSISTENCE_MODE=prisma` e `DATABASE_URL` de
um PostgreSQL descartável exclusivo do hub, separado da base de controle do MCP.
Com o ambiente preparado, reproduza o filtro da [CI](../.github/workflows/ci.yml).

```sh
npm run test:gestao-q01 -- -t "spawns two HTTP replicas"
```

As portas 5381 e 5382 são referências da [fixture](../tests/integration/helpers/gestao_q01_identities.ts).
O teste usa as URLs de loopback devolvidas pelos processos. Confere que são
distintas e que ambos respondem a `/api/v1/health/live`. A propagação de
revogação, a visibilidade do catálogo e a entrega de eventos entre réplicas
exigem verificações específicas.
