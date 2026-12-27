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
O [teste de réplicas](../tests/integration/gestao_q01_replicas.integration.test.ts)
roda sozinho na [CI](../.github/workflows/ci.yml), sem filtrar os demais casos por nome.

```sh
npm run test:gestao-q01 -- tests/integration/gestao_q01_replicas.integration.test.ts
```

As portas 5381 e 5382 são referências da [fixture](../tests/integration/helpers/gestao_q01_identities.ts).
O ensaio usa duas portas distintas em loopback, confere `/api/v1/health/live`
em ambas e autentica em B a conta criada e aprovada em A, verificando o mesmo ID.

## Presença, acesso e recuperação

A [suíte distribuída](../tests/integration/gestao_replicas.integration.test.ts)
inicia dois processos Prisma com IDs distintos, PostgreSQL e Redis compartilhados.
Use serviços descartáveis e exclusivos. Configure `DATABASE_URL`, aplique
`npm run db:migrate:deploy` e aponte `SOCKET_IO_REDIS_ADAPTER_URL` e
`REST_SOCKET_EVENT_IDEMPOTENCY_REDIS_URL` para o Redis de teste. No processo
principal use `NODE_ENV=test`, `CONTAINER_PERSISTENCE_MODE=memory`,
`CI=true` e `INTEGRATION_REDIS_TESTS_ENABLED=true` para exigir infraestrutura.

```sh
npx vitest run tests/integration/gestao_replicas.integration.test.ts tests/integration/client_socket_events_redis.integration.test.ts tests/integration/infrastructure/persistence/prisma_pending_client_agent_access_writer.integration.test.ts
```

- F03, F04 e I03 conferem catálogo por titular e presença local e remota no detalhe do Client. A lista H021 continua local. Após revogar o acesso, as duas réplicas recusam o Client com o agente conectado.
- F04, F07 e F08 usam um par Socket.IO sintético que responde por ID aos pedidos HTTP autorizados. Ações e SQL não são executados. O catálogo de I/O sem negociação deve ser recusado antes de qualquer envio.
- F05 verifica PUT e DELETE autenticados em réplicas diferentes, persistência e isolamento da inscrição com chaves efêmeras, sem acionar provedor.
- [F06](../tests/integration/client_socket_events_redis.integration.test.ts) verifica entrega pelo broker, repetição da chave sem novo evento e conflito de conteúdo.
- F09 e [F10](gestao-f10.md) cobrem bloqueio, reativação, reserva exclusiva e recuperação. [I02](api/gestao-i02-isolated.md) cobre decisões e persistência por rodada.

Veja a [auditoria de evidências](api/management_mcp.md#evidência-pendente-por-caso)
para conferir os relatórios e distinguir essas provas das homologações externas.
