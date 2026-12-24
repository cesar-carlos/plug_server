# I02 — Hub isolado (dois processos)

Ensaio local entre o processo de teste e um hub filho. O perfil padrão
mantém as rotas de gestão desligadas e preserva o contrato de execução do MCP.

## Porta

`127.0.0.1:5388` (`GESTAO_I02_HUB_PORT`). Nunca 5188 nem 5288.

## Como subir

Execute na raiz do hub consolidado.

```sh
npm run test:gestao-i02
```

O teste cria um **processo filho** (`tests/integration/helpers/gestao_i02_child.ts`)
com `NODE_ENV=test`, `CONTAINER_PERSISTENCE_MODE=memory` e o REST local
(`POST /api/v1/client/me/agents`, `POST /api/v1/me/client-access-requests/:id/approve`).

Rotas só do harness (HTTP nativo, fora do Express de produção):

- `GET /__i02/health`
- `GET /__i02/fixture`

## Limites da prova

A [suíte I02](../../tests/integration/gestao_i02_isolated.integration.test.ts)
verifica que a gestão está desligada, recusa revisão divergente e prova parcial,
aceita a decisão vigente e recusa a repetição. Usa memória.
O [processo filho](../../tests/integration/helpers/gestao_i02_child.ts)
também informa `managementRoutesMounted` para ensaios separados com
[H03 habilitado](management_grants.md). O ensaio de [duas réplicas com PostgreSQL](../gestao-q01-harness.md#duas-réplicas-http)
tem escopo próprio. Para fixar o contrato do consumidor, use uma revisão publicada.
