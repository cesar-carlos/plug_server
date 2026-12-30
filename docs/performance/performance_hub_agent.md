# Desempenho: hub (`plug_server`) ↔ `plug_agente`

Guia de otimização e variáveis relevantes. Complementa `docs/api/api_rest_bridge.md` e `docs/socket/socket_relay_protocol.md`. Defaults formais: `docs/configuration.md` (`env.ts`, `.env.example`).

**Quotas e respostas 429/503 (integradores):** numeros e envelopes canonicos em [`docs/limits/limites_acesso_e_quotas.md`](../limits/limites_acesso_e_quotas.md). Este guia foca tuning operacional, nao a matriz completa de limites.

**Produção (`NODE_ENV=production`) sem variável definida:** o `env.ts` aplica automaticamente `SOCKET_IO_TRANSPORTS=websocket`, `SOCKET_IO_HTTP_COMPRESSION=false`, `PAYLOAD_FRAME_GZIP_LEVEL=3`, `SOCKET_AUDIT_HIGH_VOLUME_SAMPLE_PERCENT=25`. Ver tabela em `docs/configuration.md`. Definir a variável explicitamente substitui estes ramos.

**Canais do consumer:** REST (`POST /api/v1/agents/commands`) vs Socket (`/consumers`) — escolha do cliente; REST agrega streams. Resumo em `docs/PROJECT_OVERVIEW.md`.

## Transporte Socket.IO

As correções de comunicação de 2026-10-03 mantêm o profile 2.11.2. Normalizar
chunks colunares exige expansão no hub e reencode/assinatura; o fast-path de
bytes continua apenas para chunks convencionais. Observe bytes recebidos e
normalizados, espera de preparação/refresh e cardinalidade após drenagem.
Controles grandes no agente usam decode assíncrono ordenado por sessão; o
pool compartilha capacidade de JSON/GZIP/HMAC e cancela ativos no shutdown.

Compare base e candidata com o mesmo harness, dataset, configuração e nove
repetições, sem cargas concorrentes de teste. Preserve os gates existentes;
cenários novos comparáveis exigem p95 ≤ 105%, throughput ≥ 85% e crescimento
de heap ≤ 110% da base. Frames antes rejeitados são avaliados por correção,
capacidade e memória. Nenhum ganho percentual deve ser declarado sem medição.
Promova primeiro o hub com emissão colunar desligada; homologação requer
janelas iguais de 15 minutos e interrupção por perda, duplicação, falhas,
timeouts, regressão de contrato ou retenção de estado.

- **PayloadFrame** já aplica gzip no nível da aplicação (modo **auto** por defeito: só gzip se menor que JSON UTF-8). Depois de uma tentativa `auto` que não reduz bytes, o hub não volta a tentar gzip para o mesmo evento e a mesma faixa de tamanho (potência de 2) durante 30s. A chave não inclui o conteúdo. `always_gzip` nunca usa essa cache. O Engine.IO, por defeito, pode aplicar **permessage-deflate** no WebSocket — compressão duplicada e CPU extra.
- **Teto interno de gzip** (`payload_frame.ts` + `PAYLOAD_FRAME_MAX_GZIP_INPUT_BYTES`, defeito **524288**): JSON UTF-8 acima desse tamanho não passa por tentativa de gzip na codificação do hub (`cmp: none`); subir o valor (até **10 MiB**) se precisares de gzip em cargas grandes; payloads seguem dentro do limite de **10 MB** do contrato.
- **`PAYLOAD_FRAME_GZIP_LEVEL`** (opcional, `1`–`9`): nível zlib para `gzipSync` do hub. Omitir mantém o default do Node (~6). Valores **1–3** reduzem CPU em hubs com muito tráfego comprimido, à custa de frames ligeiramente maiores.
- **`PAYLOAD_FRAME_ASYNC_GZIP_MIN_UTF8_BYTES`** (defeito **131072**): no caminho bridge (`encodePayloadFrameBridge` para `rpc:request` ao agente), payloads JSON **elegíveis para gzip** com pelo menos este tamanho em UTF-8 usam **gzip assíncrono** (`zlib.gzip` via `promisify`) em vez de `gzipSync`, aliviando bloqueios longos no event loop em frames grandes. **`0`** força sempre gzip síncrono (comportamento antigo).
- **Envelope `traceId` em pedidos ao agente**: `rpc:request` (REST/relay) e `rpc:stream.pull` usam **`omitTraceId: true`** no envelope; a correlação fica em `requestId` / `meta.trace_id` no JSON-RPC quando aplicável.
- **Inbound `decodePayloadFrameAsync`**: `rpc:response`, acks do agente, decode do relay (`relay:rpc.request` / `relay:rpc.stream.pull`) e agora também `rpc:chunk` / `rpc:complete` usam decode assíncrono ordenado por socket. Para `cmp: gzip` e comprimido ≥ **`PAYLOAD_FRAME_ASYNC_GUNZIP_MIN_COMPRESSED_BYTES`** (defeito **1**), usa **gunzip assíncrono**. `0` = sempre síncrono em todos os usos async. O gunzip para no menor entre o tamanho declarado, o teto de 10 MiB e `comprimido × maxInflationRatio` já negociados — não há teto novo.
- **Compressão efectiva por agente**: no dispatch (REST/relay), o hub respeita as `compressions` anunciadas pelo agente. Se o agente não anunciar `gzip`, o hub força `cmp: none` por defeito e rejeita override `always`/`gzip`.
- **`SOCKET_IO_SERVE_CLIENT=false`** (defeito): o hub não expõe o ficheiro cliente `socket.io` por HTTP — menos trabalho no pipeline e superfície menor. Clientes devem usar `socket.io-client` via npm/CDN.
- **`SOCKET_IO_HTTP_COMPRESSION`**: compressão zlib nas respostas do transporte **polling**. Se em produção só usas **`SOCKET_IO_TRANSPORTS=websocket`**, definir `SOCKET_IO_HTTP_COMPRESSION=false` evita trabalho inútil em upgrades/handshake ocasional de polling.
- **`SOCKET_IO_PER_MESSAGE_DEFLATE=false`** (recomendado): desliga deflate na camada WS quando se usa `PayloadFrame` com gzip opcional.
- **`SOCKET_IO_MAX_HTTP_BUFFER_BYTES`**: deve cobrir o teto de frame do contrato (**10 MB** alinhado a `payload_frame.ts`). Valores abaixo disso podem falhar em payloads grandes mesmo com JSON-RPC válido.
- **`SOCKET_IO_TRANSPORTS`**: `websocket,polling` (defeito) para compatibilidade; em produção com clientes estáveis, `websocket` reduz handshake inicial e evita long-polling.
- **Heartbeat** (`SOCKET_IO_PING_INTERVAL_MS`, `SOCKET_IO_PING_TIMEOUT_MS`): opcionais; defaults Engine.IO **25000** / **20000** ms. Intervalos maiores reduzem tráfego e CPU com muitas ligações lentas; garantir `pingInterval > pingTimeout` e ajustar timeouts de cliente/rede em conjunto.
- **`SOCKET_IO_TRANSPORTS=websocket`**: o hub define `allowUpgrades: false` no Engine.IO (sem tentativa de upgrade polling→WS quando só existe transporte WebSocket).
- **PayloadFrame em streams relay** (`relay:rpc.chunk` / `relay:rpc.complete`, acks em batch): o envelope pode **omitir `traceId`** para evitar `randomUUID()` por mensagem em caminhos de alto débito; a correlação continua via `requestId` no envelope e nos dados JSON-RPC.
- **Relay hub → consumer**: emissões para o consumer (`relay:rpc.response`, `relay:rpc.chunk`, `relay:rpc.complete`, acks relay, replay idempotente, timeout) passam por **`encodePayloadFrameBridge`** dentro de **`relay_outbound_queue.ts`**: fila **serial por `requestId`** (`enqueueRelayOutbound`) para preservar ordem com gzip assíncrono (`PAYLOAD_FRAME_ASYNC_GZIP_MIN_UTF8_BYTES`, mesmo limiar que hub→agente). Com **`PAYLOAD_FRAME_ASYNC_GZIP_MIN_UTF8_BYTES=0`**, o caminho volta a gzip síncrono dentro do bridge. Mitigações de CPU/tamanho: `PAYLOAD_FRAME_GZIP_LEVEL` (1–3), menos linhas por chunk no agente, payloads abaixo do limiar de gzip.
- **Forward sem re-gzip**: quando o body JSON-RPC não é mutado, o hub pode reutilizar `wireBytes` comprimidos do agente (`encodePayloadFrameFromPreencodedWire`) em vez de gunzip→gzip; chunks com `rawForward` bufferizam só bytes + meta (rowCount) sob backpressure.
- **Presence Redis**: `syncAgentHubPresenceOnTouch` renova TTL no Redis no máximo a cada `AGENT_HUB_PRESENCE_TTL_MS / 3` (liveness local no heartbeat continua incondicional).
- **Heartbeat**: decode síncrono (`decodePayloadFrame`) para frames de controlo pequenos; ack continua em `encodePayloadFrameHotPath`.
- **Métricas da fila relay** (`GET /metrics`): `plug_socket_relay_outbound_queue_*` (jobs terminados/falhados, soma/média/máx. duração do job em ms, gauge `inflight_request_ids`). PromQL em `docs/observability/observability.md`.
- **Overload gate O(1)**: os handlers de `/consumers` leem estado cacheado da fila relay (backlog/p95) e o refresh pesado (percentis + varredura órfãos) fica no sweep periódico/métricas. Isso reduz CPU por evento em `relay:conversation.start`, `relay:rpc.request` e `relay:rpc.stream.pull`.
- **Drain em lote por `requestId`**: chunks buffered são drenados em jobs agregados da fila outbound (sem perder ordenação), reduzindo custo de Promise chaining e de encode por chunk em bursts.
- **Lookup relay durante `rpc:stream.pull`**: ao drenar buffer interno após um pull, o hub reutiliza a rota relay já resolvida onde possível (`rpc_bridge_stream_pull.ts`), evitando consultas repetidas ao registo por chunk no mesmo tick.
- **Touch de conversa no stream**: `SOCKET_RELAY_CONVERSATION_TOUCH_DEBOUNCE_MS` (defeito **0**) limita writes de `lastSeenAtMs` no flood de chunks; o TTL de idle não muda.
- **Circuit / latency maps**: prune O(n) no hot path de `getCircuitState` / `observeAgentLatency` é debounceado (~30 s). O snapshot de métricas (`pruneAgentHealthMaps`) continua a podar na hora.

**Nota de hot path:** `rpc:chunk` ja chega decodificado como `PayloadFrame`; o
hub usa `originalSize` do envelope para aplicar limites de bytes em relay e no
materializador REST. O fallback por serializacao JSON continua para chamadas
legadas/testes sem metadata, mas nao fica no hot path normal.

## REST vs streaming

- **Pipeline HTTP (`app.ts`)**: o rate limit global de **`/api/v1`** corre **antes** de `express.json`, para rejeitar abusos sem parse de corpo; a rota pesada continua protegida por `REST_AGENTS_COMMANDS_RATE_LIMIT_*` depois de `requireAuth` (métricas `plug_rest_http_rate_limit_*`).
- **`POST /api/v1/agents/commands`** com `sql.execute` que devolve `stream_id`: o hub **materializa** o stream (vários `rpc:stream.pull` internos) e responde HTTP com **um** JSON — mais latência e RAM que Socket.
- **Junção de linhas no materializador** (`mergeSqlStreamRpcResponse`): os chunks são concatenados com loop (sem `push(...rows)`), para não bater nos limites de argumentos do motor JS quando há dezenas de milhares de linhas por chunk.
- **`max_rows` efetivo**: o bridge aplica clamp de `options.max_rows` ao limite negociado por agente (mínimo entre contrato do hub e limite anunciado pelo agente, quando presente), reduzindo risco de pedidos acima da capacidade declarada.
- Para resultados muito grandes, preferir **`agents:command`** ou **relay** com chunks em tempo real e `stream_pull` explícito.

## Variáveis de ambiente (throughput)

| Variável | Efeito |
| -------- | ------ |
| `SOCKET_REST_STREAM_PULL_WINDOW_SIZE` | Janela pedida pelo materializador REST (defeito **256**), cortada por `maxStreamPullWindowSize` do agente e por `SOCKET_REST_STREAM_PULL_MAX_WINDOW_SIZE`. A recomendação do agente (em geral 12) vale quando o caller omite a janela, como no relay sem `window_size`. Maior janela reduz idas e voltas e aumenta chunks em voo. |
| `SOCKET_REST_SQL_STREAM_MATERIALIZE_MAX_ROWS` / `MAX_CHUNKS` | Tetos na agregação REST de `sql.execute` com `stream_id` (defeito **1_000_000** linhas; **100_000** frames `rpc:chunk`). `0` continua a significar ilimitado, mas deixou de ser o default. Exceder → **503** fail-fast; streams muito grandes devem usar Socket. |
| `SOCKET_REST_AGENT_MAX_INFLIGHT` / `MAX_QUEUE` / `QUEUE_WAIT_MS` | Paralelismo e fila por agente no bridge REST (defeitos **32** / **64** / **200** ms). Observar `plug_socket_relay_rest_dispatch_*` em `GET /metrics` para profundidade agregada; subir `INFLIGHT`/`MAX_QUEUE` se bursts forem saudáveis e o agente aguentar; `QUEUE_WAIT_MS` baixo falha cedo com `Retry-After`. |
| `SOCKET_RELAY_AGENT_MAX_INFLIGHT` / `MAX_QUEUE` / `QUEUE_WAIT_MS` | Paralelismo e fila por agente no relay (defeitos **32** / **64** / **200** ms). Observar `plug_socket_relay_dispatch_*`; overload retorna `SERVICE_UNAVAILABLE` com `retryAfterMs`. |
| `SOCKET_RELAY_STREAM_IDLE_TIMEOUT_MS` / `SOCKET_RELAY_STREAM_MAX_LIFETIME_MS` | Encerram streams relay abertas sem `rpc:complete` (defeitos **30000** / **300000** ms), removendo rotas/buffers e emitindo `relay:rpc.complete` com `RELAY_STREAM_TIMEOUT`. |
| `SOCKET_RELAY_CONVERSATION_TOUCH_DEBOUNCE_MS` | Debounce de `lastSeenAt` no hot path de stream (defeito **0** = cada touch). `5000` reduz writes no registry em floods de chunk. |
| `SOCKET_RELAY_RATE_LIMIT_MAX_REQUESTS` / `..._CONVERSATION_STARTS` | Teto de pedidos relay por janela; subir em workloads intensos (com cuidado). |
| `SOCKET_RATE_LIMIT_REDIS_URL` | Redis opcional para rate limits Socket compartilhados entre replicas. Mantem fallback fail-open local; nao substitui sticky sessions porque conversas, pending requests, streams e idempotencia relay continuam em memoria. |
| `SOCKET_IO_REDIS_ADAPTER_URL` | Redis adapter opcional do Socket.IO para rooms/pubsub entre replicas. Ajuda `client:custom.*` e contagens remotas, mas nao externaliza pending requests, conversas relay ou registry de agente. |
| `REST_SOCKET_EVENT_IDEMPOTENCY_REDIS_URL` | Redis opcional para replay/conflito e lock da primeira emissao de `client:custom.*` entre replicas. Use junto de `SOCKET_IO_REDIS_ADAPTER_URL` quando publicar com idempotencia em ambiente multi-replica. |
| `SOCKET_AGENTS_STREAM_PULL_RATE_LIMIT_MAX_CREDITS` | Limite por creditos do `agents:stream_pull` legacy. `0` conserva comportamento anterior; valores positivos protegem o agente/hub de pull bursts. |
| `SOCKET_AGENTS_COMMAND_RATE_LIMIT_WEIGHTED_COSTS` | Quando `true`, `agents:command` debita custo proporcional para batch/`sql.executeBatch`. Deixe `false` durante migracao se clientes dependem do antigo limite por evento. |
| `SOCKET_RELAY_MAX_BUFFERED_CHUNKS_*` | Backpressure relay (defeitos **256** por pedido, **25600** global); mais buffer = mais throughput até ao limite de memória. |
| `AGENT_SQL_BULK_INSERT_MAX_ROWS` / `AGENT_SQL_BULK_INSERT_MAX_JSON_BYTES` | Caps antes de montar `PayloadFrame` para `sql.bulkInsert` (defeitos **50000** linhas / **10 MiB** de JSON serializado em `params`); cargas maiores devem ser loteadas pelo cliente. |
| `SOCKET_AUDIT_BATCH_MAX` / `FLUSH_MS` | Menos round-trips à DB em auditoria. |
| `REST_AGENTS_COMMANDS_RATE_LIMIT_*` | Limite por utilizador (`sub`) no REST + opcional por IP; `agents:command` usa os mesmos números (contador Socket separado). |
| `PAYLOAD_FRAME_GZIP_LEVEL` | Trade-off CPU vs tamanho no gzip do `PayloadFrame` (hub → agente / relay). |
| `PAYLOAD_FRAME_ASYNC_GZIP_MIN_UTF8_BYTES` | Gzip assíncrono no bridge (defeito **131072** UTF-8); `0` = só síncrono. |
| `PAYLOAD_FRAME_ASYNC_GUNZIP_MIN_COMPRESSED_BYTES` | Gunzip assíncrono inbound (defeito **1** byte comprimido); `0` = só síncrono. |
| `SOCKET_AGENT_KNOWN_IDS_MAX` | Limite do conjunto de agentIds offline lembrados (`0` = ilimitado). |
| `SOCKET_AUDIT_HIGH_VOLUME_SAMPLE_PERCENT` | Amostragem em `relay:rpc.chunk` (fora de produção **100**; em produção sem env **25**). |
| `SOCKET_IO_SERVE_CLIENT` / `HTTP_COMPRESSION` / `PING_*` | Ver secção *Transporte Socket.IO* acima. |

Os buffers relay agora possuem dois tipos de teto: quantidade de chunks
(`SOCKET_RELAY_MAX_BUFFERED_CHUNKS_PER_REQUEST`,
`SOCKET_RELAY_MAX_TOTAL_BUFFERED_CHUNKS`) e bytes UTF-8 estimados
(`SOCKET_RELAY_MAX_BUFFERED_BYTES_PER_REQUEST`,
`SOCKET_RELAY_MAX_TOTAL_BUFFERED_BYTES`). Ajuste ambos em conjunto para evitar
que poucos chunks muito grandes consumam memoria excessiva.

## Presets recomendados (`.env`)

Copia as linhas para o teu `.env` e ajusta por carga. Valores aqui **substituem** os defaults de `env.ts`. Fragmento comentado também em [`.env.example`](../../.env.example) (secção *Performance presets*).

### Baseline produção (sem copiar nada)

Com `NODE_ENV=production` e variáveis **omitidas**, o hub já aplica: `SOCKET_IO_TRANSPORTS=websocket`, `SOCKET_IO_HTTP_COMPRESSION=false`, `PAYLOAD_FRAME_GZIP_LEVEL=3`, amostragem de auditoria em chunks relay a **25%**. Confirma `SOCKET_IO_PER_MESSAGE_DEFLATE=false` (defeito). No boot, `logSocketPerfBootstrapHints` emite `WARN` se overrides de produção forem piores (deflate on, polling, gzip level > 3). Se houver TTL positivo para autorização, o [diagnóstico de inicialização](../../src/shared/config/log_socket_perf_bootstrap_hints.ts) emite `socket_auth_snapshot_ttl_ignored_for_authority`. Com `SOCKET_IO_REDIS_ADAPTER_URL` definido, o boot também emite `INFO` `socket_relay_sticky_sessions_required`.

### SLOs do bench inbound (Fase 0)

O cenário [inbound](../../tests/performance/socket_bridge_bench.test.ts) de `npm run test:perf:socket-bridge` mede os handlers em processo,
sem JWT, SQL ou rede. Cada amostra unary so termina quando o forward ao consumer
foi chamado; streams aguardam todos os chunks e o complete. O teste desativa
a auditoria de alto volume, aquece os cenarios e forca GC entre repeticoes.
Executa tres rodadas completas: o gate usa a mediana das metricas entre rodadas
para tolerar pausas ocasionais do host, mas exige ordem correta e zero chunks
perdidos em todas elas. O heap de cada rodada e o **maior crescimento observado
desde o inicio da rodada medida**; o gate usa a mediana dos tres crescimentos,
sem incluir a memoria previamente ocupada pelo runner. Publica
p50/p95/p99, throughput, bytes e ordem em
`tmp/socket-bridge-bench.json`.

O gate compara com a revisao-base **na mesma maquina de CI**, quando ela ja tem
o harness; no primeiro merge que introduz o benchmark, faz apenas o gate
funcional e emite um aviso de bootstrap. Localmente, a execucao padrao mede
e verifica apenas corretude, pois carga concorrente no workstation altera
fortemente latencia e throughput; para comparar deliberadamente com o fixture
versionado na mesma plataforma/versao Node, use
`SOCKET_BRIDGE_BENCH_COMPARE_LOCAL=1`. Os limites do gate comparativo sao:

- p95 ate 5% acima do baseline, com piso absoluto de ruido de 0,03 ms nos
  cenarios unary e 0,08 ms no stream normal; o stream lento nao tem esse piso;
- throughput no minimo 85% para unary/stream lento e 70% para stream normal;
- crescimento de heap amostrado ate 10% acima do baseline;
- nenhum chunk valido perdido ou fora de ordem.

Esses pisos foram necessarios porque operacoes submilissegundo oscilaram mais
que 5% mesmo no mesmo host. Os SLOs produtivos de 5%/10% continuam sendo
avaliados com carga representativa e janelas de observacao, nao inferidos deste
microbenchmark. Atualizar o fixture requer revisao explicita via
`npm run test:perf:socket-bridge` seguido de
`node --import tsx scripts/socket-bridge-bench.mjs --update-baseline`, apos
confirmar que o relatorio em `tmp/` e representativo (rodar isolado, sem outras
cargas no host). O update le o relatorio do Vitest para manter comparavel o
heap do fixture; o script standalone tem outro custo de memoria.

No cenário `relay_loopback_stream`, a versão 7 do
[benchmark Socket](../../tests/performance/socket_bridge_bench_harness.ts) aquece
256 fluxos e mede 512 por repetição. Com 128 fluxos, havia só seis observações
acima do p95 pelo método do posto mais próximo. Com 512, há 25. O teste exige
essa amostragem em cada rodada. O consumidor lento mantém a carga anterior.
A base e a candidata usam o mesmo código de medição, nove repetições e três
rodadas cada. O limite de p95 do loopback continua em 5% com piso de 0,03 ms,
o de vazão em 85% e o de crescimento do heap em 10%.

A [CI](../../.github/workflows/ci.yml) guarda os relatórios das rodadas
pareadas em `tmp/socket-trials/`. A etapa de comentário no PR é opcional.
O resultado final exige sucesso dos jobs de benchmark quando executados.
Veja o [histórico de medições](e2e_benchmark_hub_agent.md#histórico-de-medições)
para o desenho da comparação REST e Socket.

### Cobertura da CI para mudanças de Node

Em pull requests, alterar apenas `.nvmrc` ou apenas `Dockerfile` já aciona
os benchmarks REST e Socket e a matriz de comunicação da [CI](../../.github/workflows/ci.yml).
Os benchmarks executam as duas revisões com a versão de Node da candidata.
Essa comparação, por si só, não mede a diferença entre Node 24 e Node 26.

A matriz testa os contratos e a comunicação Socket.IO com o agente em
`main`, `v1.8.5` e `v1.8.6`. Apenas `main` exercita o transporte Dart de
produção e a recuperação sintética de operações SQL. O [workflow nativo](../../.github/workflows/native-agent-tests.yml)
verifica a inicialização e a reinicialização no Windows com o agente de
`main`. Testes de esquema com as tags históricas não comprovam a execução
dos binários instalados. Veja as [dispensas de validação manual](../decisions/2026-10-24-manual-release-validation-waiver.md).

### Snapshots de auth / agent access

Defaults de segurança: `SOCKET_AUTH_ACCOUNT_SNAPSHOT_TTL_MS=0` e
`SOCKET_CONSUMER_AGENT_ACCESS_SNAPSHOT_TTL_MS=0` (DB a cada evento sensível).
Valores `> 0` são ignorados para autorização: bloqueio e perda de papel sobem
`authority_version` sem rotacionar a senha, e a invalidação é só in-process.
Não use 15–30s nesses caches para carga. Ver `.env.example`.

### Alto throughput (muito relay + streams, RAM suficiente)

- Menos round-trips no materializador REST e mais buffer no relay (mais memória por pedido / global).

```bash
SOCKET_REST_STREAM_PULL_WINDOW_SIZE=512
SOCKET_RELAY_MAX_BUFFERED_CHUNKS_PER_REQUEST=512
SOCKET_RELAY_MAX_TOTAL_BUFFERED_CHUNKS=51200
SOCKET_RELAY_MAX_BUFFERED_BYTES_PER_REQUEST=33554432
SOCKET_RELAY_MAX_TOTAL_BUFFERED_BYTES=536870912
# Opcional: mais comandos REST concorrentes por agente (monitorar latência p99)
# SOCKET_REST_AGENT_MAX_INFLIGHT=48
# SOCKET_REST_AGENT_MAX_QUEUE=96
```

### Streams maiores

- Ajustar janela e byte caps em conjunto. Subir apenas a janela pode aumentar o
  burst de chunks sem memoria suficiente para absorver backpressure.

```bash
SOCKET_REST_STREAM_PULL_WINDOW_SIZE=512
SOCKET_REST_STREAM_PULL_MAX_WINDOW_SIZE=1024
SOCKET_RELAY_MAX_BUFFERED_BYTES_PER_REQUEST=33554432
SOCKET_RELAY_MAX_TOTAL_BUFFERED_BYTES=536870912
```

### Priorizar menos bloqueio do event loop (JSON/gzip grandes)

- Gzip/gunzip assíncronos disparam mais cedo (útil quando há muitas respostas comprimidas médias/grandes).

```bash
PAYLOAD_FRAME_ASYNC_GZIP_MIN_UTF8_BYTES=65536
PAYLOAD_FRAME_ASYNC_GUNZIP_MIN_COMPRESSED_BYTES=32768
```

### Mais compressão hub→agente em payloads grandes

- Só se a CPU aguentar; sobe uso de zlib até ao teto de frame.

```bash
PAYLOAD_FRAME_MAX_GZIP_INPUT_BYTES=1048576
# PAYLOAD_FRAME_GZIP_LEVEL=2
```

### Gzip com menor CPU

- Para hubs CPU-bound com muito `PayloadFrame` comprimido, comparar niveis baixos.
  O default de producao ja usa nivel 3 quando a variavel esta omitida.

```bash
PAYLOAD_FRAME_GZIP_LEVEL=1
# ou
PAYLOAD_FRAME_GZIP_LEVEL=2
```

### VM pequena / menos trabalho de fundo

- Menos tarefas async zlib para payloads médios; sweep de idempotência menos frequente.

```bash
PAYLOAD_FRAME_ASYNC_GZIP_MIN_UTF8_BYTES=262144
PAYLOAD_FRAME_ASYNC_GUNZIP_MIN_COMPRESSED_BYTES=131072
SOCKET_RELAY_IDEMPOTENCY_CLEANUP_INTERVAL_MS=180000
```

### Auditoria em alta carga

- Reduzir sample de eventos de chunk quando o custo de auditoria competir com
  throughput. Mantenha eventos de controle/erro sem depender desse sample.

```bash
SOCKET_AUDIT_HIGH_VOLUME_SAMPLE_PERCENT=10
# ou
SOCKET_AUDIT_HIGH_VOLUME_SAMPLE_PERCENT=25
```

### Resultados muito grandes: canal em vez de só tunar env

- Para menor latência e RAM, preferir **`agents:command`** ou **relay** com chunks em tempo real em vez de aumentar só a janela do REST materializado.

## Estrategia de auditoria (custo x rastreabilidade)

`recordSocketAuditEvent` é assíncrono e batelado, mas continua a consumir CPU/DB
em tráfego alto (sobretudo `relay:rpc.chunk`). Ajusta por perfil:

- **Normal (ambiente estável):** manter defaults (`SOCKET_AUDIT_BATCH_MAX=48`, `SOCKET_AUDIT_BATCH_FLUSH_MS=200`, sample de chunk conforme ambiente)
- **Throughput alto:** reduzir `SOCKET_AUDIT_HIGH_VOLUME_SAMPLE_PERCENT` (ex.: 10-25) e aumentar `SOCKET_AUDIT_BATCH_MAX` com cuidado
- **Troubleshooting curto:** subir sample temporariamente (ex.: 100) por janela limitada e reverter após coleta

Guardrails operacionais:

1. nunca abrir troubleshooting com sample alto sem prazo para rollback;
2. acompanhar `plug_socket_audit_writes_failed_total`;
3. se `writes_failed_total` subir com tráfego, reduzir sample de chunk antes de subir infra;
4. manter eventos de controlo/erro com prioridade, e usar sample agressivo apenas para volume de chunk.

## Checklist operacional

1. Baseline em `/metrics` (latência bridge REST, relay, `plug_rest_sql_stream_materialize_pulls_total`) antes de mudar env.
2. Garantir **sem** dupla compressão: `SOCKET_IO_PER_MESSAGE_DEFLATE=false` e, em produção WS-only, `SOCKET_IO_HTTP_COMPRESSION=false`.
3. Depois de alterar buffers relay/REST, monitorar RSS do processo e rejeições (`503` / overload).
4. Multi-instância HTTP: presets **não** resolvem partilha de estado — ver secção seguinte e `api_rest_bridge.md`.

## Rollout agressivo (faseado)

Usa este fluxo para aplicar várias melhorias sem perder controle:

1. **Fase 0 (baseline):** recolher snapshot completo (secção *Baseline antes/depois*).
2. **Fase 1 (baixo risco):** ajustes de documentação operacional + política de canal.
3. **Fase 2 (código):** mudanças de handshake/sync e validação em testes de integração.
4. **Fase 3 (tuning):** aplicar presets de throughput ou baixa latência por ambiente.
5. **Fase 4 (já shipped):** unary fast-path via `fastPath: true` no envelope; ver `docs/studies/relay_fastpath_study.md` (historico) e o contrato em `socket_relay_protocol.md`. Kill switch: `SOCKET_RELAY_FAST_PATH_FORBIDDEN`.

Critérios de promoção entre fases:

- sem regressão de contrato (`npm run test:contract`);
- sem regressão funcional em socket/relay;
- sem aumento persistente de `failed_total`, `requestTimeouts` ou `overload_rejected_total`.

Rollback rápido:

- restaurar `.env` anterior;
- reverter fase atual (não avançar para próxima sem estabilizar);
- validar retorno ao baseline nas mesmas métricas da janela de comparação.

## Baseline antes/depois (obrigatorio)

Antes de aplicar tuning ou refactor no bridge, recolhe um baseline de **15-30 minutos**
com carga representativa. Usa sempre a mesma janela e o mesmo perfil de tráfego para
comparar antes/depois.

Indicadores minimos para snapshot:

- Throughput e falhas REST: `plug_rest_bridge_requests_total`, `plug_rest_bridge_requests_failed_total`
- Custo do hot path relay: `plug_socket_relay_frame_decode_avg_ms`, `plug_socket_relay_bridge_encode_avg_ms`, `plug_socket_relay_buffer_drain_avg_ms`
- Estado da fila outbound relay: `plug_socket_relay_outbound_queue_backlog`, `plug_socket_relay_outbound_queue_job_duration_p95_ms`, `plug_socket_relay_outbound_queue_overload_rejected_total`
- Saturacao de capacidade: `plug_socket_relay_rest_global_pending_cap_rejected_total`, `plug_socket_relay_rest_agent_queue_full_rejected_total`, `plug_socket_relay_rest_agent_queue_wait_timeout_rejected_total`
- Custo de auditoria: `plug_socket_audit_writes_attempted_total`, `plug_socket_audit_writes_sample_skipped_total`, `plug_socket_audit_writes_failed_total`
- Fluxos de stream materializado REST: `plug_rest_sql_stream_materialize_pulls_total`, `plug_rest_sql_stream_materialize_completed_total`, `plug_rest_sql_stream_materialize_rows_merged_sum`

Template recomendado de comparacao:

| Indicador | Baseline | Pos-mudanca | Delta | Observacao |
| --------- | -------- | ----------- | ----- | ---------- |
| `relay_outbound_backlog` |  |  |  |  |
| `relay_job_duration_p95_ms` |  |  |  |  |
| `relay_bridge_encode_avg_ms` |  |  |  |  |
| `relay_frame_decode_avg_ms` |  |  |  |  |
| `rest_bridge_failed_rate` |  |  |  |  |
| `socket_audit_sample_skipped_rate` |  |  |  |  |
| `rest_stream_rows_merged_rate` |  |  |  |  |

Regra de rollout:

1. medir baseline;
2. alterar **um bloco por vez** (handshake, auditoria, limites, etc.);
3. medir novamente na mesma janela;
4. manter a mudanca apenas se houver ganho sem aumentar erro/timeouts.

## Escala horizontal

- Correlação REST e muito estado do bridge ficam **em memória** por instância. Várias réplicas HTTP sem afinidade ou store partilhado degradam o comportamento. Ver notas em `api_rest_bridge.md` (gaps / réplicas).

## Agente (`plug_agente`)

- O hub anuncia `extensions.parallelBatchDispatch` em `agent:capabilities` para desbloquear dispatch paralelo de batches JSON-RPC read-only no agente (REST array e `sql.executeBatch`). Requer agente `2.11.2+` com `feature_enable_parallel_json_rpc_batch_dispatch`.
- Relay consumer batch (`SOCKET_RELAY_BATCH_ENABLED=true`, P3) reduz RTT consumer↔hub via `relay:rpc.request.batch`; cada item continua como `rpc:request` separado no agente.
- Migração de canal (REST materializado → relay, fastPath, Opcao A): `docs/plug_agente/05_channel_migration_performance.md`.
- Afinar limites negociados no handshake (`max_rows`, streaming, chunking) e carga SQL no próprio agente; o hub só encaminha.
- Benchmark E2E com ODBC e `multi_result` (repositório `plug_agente`): visão geral hub ↔ agente em `docs/performance/e2e_benchmark_hub_agent.md`.

## Fast-path relay (estudo)

Existe um estudo técnico para caminho opcional de relay com menos transformação
no hub, condicionado a benchmark e feature flag:

- `docs/studies/relay_fastpath_study.md`

## Métricas

- `GET /metrics` / `GET /api/v1/metrics`: latência bridge REST, relay, pulls de materialização, auditoria — usar para validar mudanças de env.
- Novas séries úteis para hot path relay:
  - `plug_socket_relay_overload_check_*`
  - `plug_socket_relay_frame_decode_*`
  - `plug_socket_relay_command_validate_*`
  - `plug_socket_relay_bridge_encode_*`
  - `plug_socket_relay_chunk_forward_jobs_*`
  - `plug_socket_relay_buffer_drain_*`
  - `plug_socket_relay_outbound_queue_overload_state_refresh_total`
  - `plug_socket_relay_outbound_queue_overload_cache_p95_ms`
  - `plug_socket_relay_late_response_after_timeout_total` — respostas de agente descartadas após timeout da rota relay (diagnóstico de agentes lentos ou clock skew).
  - `plug_socket_relay_outbound_job_failure_notified_total` — falhas no job outbound do relay em que um frame de erro sintético foi emitido ao consumer (`BRIDGE_OUTBOUND_PROCESSING_FAILED`).
  - `plug_agent_parallel_batch_dispatch_negotiated_total` — agentes que negociaram `parallelBatchDispatch` no registro (adoção; dispatch continua no agente).
