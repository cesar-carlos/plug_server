# E2E, benchmark e desempenho: hub (`plug_server`) ↔ agente (`plug_agente`)

## Objetivo

Este documento alinha **dois níveis** de teste/carga:

1. **Benchmark ODBC no agente** — mede `sql.execute`, `multi_result`, batches e streaming **dentro do processo** do `plug_agente` (sem Socket.IO nem HTTP do hub). Pool ODBC, leases e tamanhos de pool são **só** documentados e configurados no repositório `plug_agente`.
2. **Carga através do hub** — consumidores usam REST ou `/consumers`; o hub limita paralelismo **por agente** e pendências globais. Execução SQL e gestão de ligações à BD são **exclusivas** do agente.

Para desempenho com base de dados, o **plug_server** ajusta filas e limites de encaminhamento; o **plug_agente** ajusta pool, concorrência RPC e limites de resultado.

---

## Onde está cada responsabilidade

| Concern                                        | `plug_server`                                                                                      | `plug_agente`                                                            |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Pool de ligações à BD                          | _(fora de escopo)_                                                                                 | Toda a configuração e o controlo do pool ODBC                            |
| Concorrência de `rpc:request` no socket        | Encaminha eventos; não executa SQL                                                                 | Handlers em voo, backpressure, execução                                  |
| Paralelismo de pedidos HTTP ao mesmo `agentId` | `SOCKET_REST_AGENT_MAX_INFLIGHT`, `SOCKET_REST_AGENT_MAX_QUEUE`, `SOCKET_REST_AGENT_QUEUE_WAIT_MS` | O agente escala ou limita recursos internos conforme a sua implementação |
| `multi_result`                                 | Valida e reencaminha; respostas grandes = mais CPU/memória no hub (encode/decode `PayloadFrame`)   | Execução multi-recordset, buffers, normalização                          |
| Streaming / REST materializado                 | Pull interno + agregação (`SOCKET_REST_STREAM_PULL_WINDOW_SIZE`)                                   | `rpc:chunk` / `rpc:complete`, backpressure                               |

---

## Benchmark E2E no `plug_agente` (ODBC, `multi_result`)

Ficheiro principal: `test/live/odbc_rpc_benchmark_live_e2e_test.dart` (tags `live`, `benchmark`).

Cenários úteis para **multi-consulta / multi_result**:

- `rpc_sql_execute_multi_result`
- `rpc_sql_execute_multi_result_parallel`

Variáveis e modo de correr (incl. `ODBC_E2E_BENCHMARK`, `ODBC_E2E_REQUIRE_MULTI_RESULT`): ver **`plug_agente`** — `tool/e2e/check_e2e_env.dart` e `test/helpers/e2e_env.dart`.
Isto **não passa pelo `plug_server`**.

### Testes e2e no `plug_server` (comunicação com o agente)

O [executor E2E](../../scripts/run-e2e.cjs) usa
[vitest.e2e.config.mjs](../../tests/config/vitest.e2e.config.mjs) com `fileParallelism: false`.
Use um banco isolado, defina `E2E_TESTS_ENABLED=true` e execute
`npm run test:e2e`. Sem essa opção, o comando pode encerrar com código zero
sem executar a suíte.

| Cenário                                                                              | O que é exercitado                                                                                                          |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| [Comunicação](../../tests/e2e/flows/plug_agente_communication.e2e.test.ts)           | Agente simulado, autenticação, registro, heartbeat, prontidão e comandos REST e Socket.                                     |
| [Vários comandos](../../tests/e2e/flows/plug_agente_multi_command.e2e.test.ts)       | Lotes JSON-RPC, `sql.executeBatch`, notificações e lotes mistos com agente simulado.                                        |
| [Servidor e agente reais](../../tests/e2e/flows/plug_agente_live_server.e2e.test.ts) | Cenário opcional com `E2E_LIVE_AGENT_ID`. Confira os demais pré-requisitos do arquivo e use apenas uma instalação de teste. |

Os cenários simulados cobrem transporte e envelopes. Registre separadamente
os testes que realmente alcançaram o agente e o banco ODBC.

## Carga com hub no meio (REST ou Socket)

Quando o tráfego vem de `POST /api/v1/agents/commands` ou `agents:command` no `/consumers`:

- O hub aplica **inflight + fila por `agentId`** e o limite global de pendências (`SOCKET_REST_MAX_PENDING_REQUESTS`).
- O agente trata `rpc:request` e **gera erros de recurso** (ex. pool esgotado) no próprio contrato RPC; o hub propaga a resposta ao consumidor.

Para `multi_result` com payloads grandes, atenção no hub a `PAYLOAD_FRAME_*`, gzip assíncrono e memória — ver `docs/performance/performance_hub_agent.md`.

Ferramentas: `autocannon` / `k6` — `docs/performance/load_testing.md`.

---

## Harnesses atuais e limites de cobertura

- `npm run test:perf:socket-bridge`: microbenchmarks de handlers e relay
  Socket.IO real em loopback, incluindo crédito atrasado e consumidor lento.
  Gzip deve ser confirmado por `cmp`, com bytes originais/transmitidos e
  contagem de frames comprimidos. Resultados novos colunares ficam separados
  em `tmp/socket-columnar-bench.json`: versões antigas rejeitavam esses frames.
- `npm run test:perf:rest-api`: HTTP real, Prisma/PostgreSQL e Redis isolados,
  agentes Socket.IO simulados, planos SQL e nove repetições. Não mede Dart/ODBC.
- `RUN_DART_SOCKET_E2E=true RUN_DART_PRODUCTION_TRANSPORT=true npx vitest run
tests/integration/agent_dart_socket_bridge.integration.test.ts`: processos
  Node/Dart separados, codecs e transporte de produção com gateway determinístico.
  `RUN_DART_ODBC_TRANSPORT=true` acrescenta o smoke ODBC real, somente com DSN
  de teste configurado no agente; ausência/falha não equivale a cobertura simulada.
  O smoke executa somente `SELECT 1 AS n` e encaminha ambos os callbacks do
  gateway: alguns drivers selecionam row-major mesmo com emissão colunar habilitada.
  Essa execução comprova o caminho ODBC real usado pelo driver, não todos os
  tipos e modos colunares nativos de outros drivers.
- O agente mede codecs em nove repetições via
  `test/infrastructure/codecs/transport_repeated_benchmark_test.dart`.
  Pool saturado, envio lento, expiração e reconexão também têm testes com gates.
- Ainda não há benchmark de carga representativa hub+Dart+ODBC com todas as
  métricas e janelas de homologação de 15 minutos executado automaticamente.
  Registre isso como pendência, sem declarar ganho percentual ou validação integral.
- Persistência partilhada de pedidos REST entre réplicas — `docs/api/api_rest_bridge.md` (gaps / réplicas).

---

## Histórico de medições

### Comparação de dependências em 2026-12-09

O [controle REST com fontes idênticas](https://github.com/cesar-carlos/plug_server/actions/runs/48373512279)
registrou p95 de 1,0725 e 1,1553 ms em `catalog_small` nos mesmos fontes, lockfile
e CPU. Nos oito processos, o throughput da primeira repetição variou de 1.247 a
1.342 pedidos/s e o da última, de 1.649 a 1.845 pedidos/s. A versão 12 aquece
essa primeira rota com 2.304 pedidos antes das nove repetições de 256 pedidos.
O relatório conserva as amostras individuais e o limite de p95 de 5%.

No Socket, a CI alterna três rodadas por revisão em processos novos e salva os
seis relatórios em `tmp/socket-trials`. A comparação usa a mediana das três
rodadas. A coleta de heap usa o V8, e o teste verifica que a auditoria simulada
libera cada evento após a entrega. O limite de crescimento de heap é de 10%.

### Benchmark REST em paralelo

O CI divide os nove cenários entre três máquinas, conforme a
[lista de grupos](../../tests/performance/rest_api_bench_groups.ts).
Cada cenário roda quatro vezes na referência e quatro na revisão candidata,
na mesma máquina e com a mesma afinidade de CPU. Cada grupo tem PostgreSQL
e Redis próprios. Os grupos que começam por outra rota também aquecem o
catálogo pequeno antes das medições.

Consulte os artefatos `rest-api-bench-catalog`, `rest-api-bench-registry` e
`rest-api-bench-refresh`. Cada um contém as revisões, as amostras e o resultado
do grupo. O check `REST bench` exige aprovação dos três. Compare cada cenário
com a referência do próprio grupo. As máquinas podem ter velocidades diferentes.

Sem `REST_BENCH_GROUP`, a execução local continua usando todos os cenários
ou a seleção explícita em `REST_BENCH_SCENARIOS`.

### Diagnóstico do benchmark REST v18

Use [o roteiro de controle A/A e confirmação](rest_benchmark_diagnostics.md)
para reproduzir uma oscilação e interpretar `decision.json`. O limite de p95
continua em +5%. Uma rodada inconclusiva bloqueia a aprovação.

### Amostragem do catálogo REST

Na [comparação de 9c06ec3 com 13ed7df](https://github.com/cesar-carlos/plug_server/actions/runs/52289949504),
o p95 excedeu o limite em `managed_clients` na primeira execução e em
`catalog_small` na segunda. Os dois cenários tiveram respostas equivalentes,
sem erros nem timeouts. As consultas SQL por pedido foram iguais entre revisões.

Para medir a dispersão, separe cada execução e cenário, reúna os p95 dos
blocos das duas revisões e divida o desvio padrão populacional pela média.
Ao agrupar três blocos consecutivos de 256 pedidos dentro de cada rodada,
esse coeficiente caiu de 12,8–14,4% para 7,4–10,1% nas quatro comparações.
Esse diagnóstico preserva as reprovações originais.

O [perfil do benchmark](../../tests/performance/rest_api_bench_groups.ts) fixa 768
pedidos por repetição nesses dois cenários. São 27.648 amostras por cenário
e revisão, em quatro rodadas de nove repetições. O p95 usa a 39ª maior
latência de cada bloco.

Na [execução da versão 16](https://github.com/cesar-carlos/plug_server/actions/runs/52292923965)
os dois cenários passaram. A consulta condicional `etag_poll` (HTTP 304)
excedeu o limite, com variação de +8,26% no p95 e −0,60% na vazão.
O coeficiente de variação do p95 foi de 20,6% nos blocos de 256 pedidos
e 10,5% ao reagrupar em blocos de 1.024 em ordem por revisão, incluindo
fronteiras entre rodadas. A versão 17 mede 1.024 pedidos por repetição
nessa rota, como em `catalog_many`, totalizando 36.864 por revisão.

Aquecimento, medianas, prazos e limites permanecem
iguais. O benchmark leva mais tempo e continua sujeito à variação do executor.
Em ajustes exclusivos da medição, use o trailer `Rest-Bench-Base` com o SHA
completo anterior à mudança de runtime para repetir a comparação original
com o mesmo executor nas duas revisões.

### Comparação do detalhe de agente entre REST 2.3.0 e 2.4.0

Os cenários `refresh_mixed` e `refresh_saturated` consultam uma lista e,
respectivamente, um ou oito detalhes de agentes locais sem extensões
negociadas. A [comparação de respostas](../../tests/performance/rest_api_bench_response.ts)
desde a versão 15 exige conexão ativa, `capabilityScope` igual a `local` e
`sourceDiscovery` igual a `null` em cada detalhe da candidata.

Somente o processo de referência coordenado com contrato REST 2.3.0 deve
omitir os dois campos. Para calcular o digest, o executor atribui à referência
os valores previstos pelo cenário. A lista e os demais campos continuam
participando da comparação. A exceção pode ser removida quando todas as
referências suportadas usarem REST 2.4.0 ou posterior.

O [teste de regressão](../../tests/unit/performance/rest_api_bench_response.test.ts)
cobre as duas respostas, inclusive a ausência ou divergência de cada campo.
A comparação exige o mesmo executor nas duas revisões. Gere os relatórios de
ambas com a versão atual e preserve os limites de desempenho.

### Diagnóstico do REST bench (2026-11-23)

A CI `45187700859` reprovou em duas tentativas ao comparar `66b7985` com
`0da5243`, que diferem somente no CHANGELOG. Os fingerprints de código,
dependências e harness eram idênticos. A primeira tentativa excedeu p95 em
`catalog_small` e `etag_poll`; a segunda, somente em `etag_poll`.
Esses resultados foram preservados e não autorizam ignorar o gate de publicação.

Foi reproduzido trabalho residual do gerador HTTP: 32 respostas concluídas
deixavam 32 timers de `AbortSignal.timeout(30000)` pendentes. O harness versão 10
possui o prazo e o cancela em `finally`, inclusive em erro de JSON e cancelamento.
O prazo de 30 segundos, amostras, repetições, agregação e limites não mudaram.
O teste de regressão usa HTTP real local e observa os recursos `Timeout` via
`async_hooks`; cobre também resposta incompleta encerrada pelo prazo.

Isso comprova a correção do acúmulo de timers, não que toda a dispersão anterior
tenha essa causa. A comparação completa deve ser repetida com o mesmo harness
nos dois checkouts, preservando todos os resultados; não repetir até obter verde
nem tratar os testes unitários como medição ponta a ponta.

## Leituras relacionadas

- [Testes de carga e evidências](load_testing.md)
- [Desempenho e limites do hub](performance_hub_agent.md)
- [Resultados múltiplos, sobrecarga e streaming materializado](../api/api_rest_bridge.md)
