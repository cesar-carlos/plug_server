# Ponte REST — POST /api/v1/agents/commands

O hub valida o pedido HTTP, encaminha o comando JSON-RPC ao agente conectado
em `/agents` e devolve um único JSON. Para receber partes do resultado em
tempo real, use o [relay Socket.IO](../socket/socket_relay_protocol.md).

| Tarefa                                    | Seções                                                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Enviar o primeiro comando                 | [Autenticação](#autenticacao), [corpo do pedido](#request-body) e [exemplos](#exemplos-de-request)      |
| Interpretar o retorno                     | [Resposta HTTP](#response-http) e [erros RPC](#catalogo-de-erros-rpc)                                   |
| Consultar ações e interagir com processos | [Catálogo](#agentactionlistavailable) e [fluxo de I/O fiel](#fluxo-rest-completo-de-io-fiel)            |
| Reconciliar uma operação SQL              | [Operações persona-v2](#persona-v2-sql-operation-contract-in-progress)                                  |
| Atualizar a integração MCP                | [Execução](#contrato-versionado-do-plug_mcp) e [gestão](management_mcp.md)                              |
| Localizar implementação e testes          | [REST e Socket.IO](../implementacoes.md#rest-e-socketio) e [SQL](../implementacoes.md#sql-e-persona-v2) |

## Fluxo REST completo de I/O fiel

O cliente usa HTTP; apenas o hub mantém o canal com o agente. Este fluxo exige
`agentActions.io` v1 negociado, `ENABLE_ACTION_IO_HOMOLOGATION=true` no ambiente
de desenvolvimento autorizado, opt-in local no agente e ação salva/aprovada.
O padrão permanece desabilitado; os exemplos não autorizam ativação em produção.
Troque os valores ilustrativos pelos seus identificadores. O programa executado
deve aceitar pipes; a ponte não interpreta conteúdo nem oferece terminal/PTY.

### 1. Autenticar o Client no hub

O Client deve estar ativo e possuir acesso aprovado ao agente.

```http
POST /api/v1/client-auth/login HTTP/1.1
Host: hub.example.com
Content-Type: application/json

{"email":"integracao@example.com","password":"SUBSTITUA_PELA_SENHA"}
```

Na resposta HTTP 200, obtenha `accessToken`; `token` é seu alias legado.
O login também emite `refreshToken` e cookie HttpOnly `client_refresh_token`.
Não registre senha, tokens ou payloads em logs.

| Credencial                 | Onde enviar                           | Responsabilidade                                                 |
| -------------------------- | ------------------------------------- | ---------------------------------------------------------------- |
| `accessToken` do login     | `Authorization: Bearer <accessToken>` | Autenticação e acesso ao hub                                     |
| Credencial local do agente | `command.params.client_token`         | Identidade Client, vínculo ao agente, scopes e allowlist da ação |

O login do hub não cria a credencial local. Ela deve ser provisionada no agente
e autorizar I/O fiel e a operação desejada. Não use o JWT do hub como substituto.

Renove o acesso com `POST /api/v1/client-auth/refresh`, `Content-Type: application/json`
e corpo `{}` usando o cookie HttpOnly. Clientes não navegador podem enviar
`{"refreshToken":"SUBSTITUA_PELO_REFRESH_TOKEN"}`; o body tem precedência sobre
o cookie. Guarde o novo par de tokens retornado. Uma renovação não autoriza
reexecutar comandos cuja resposta se perdeu. Se a renovação falhar, autentique
novamente e reconcilie usando os identificadores originais.

### 2. Iniciar a execução com input

Todas as chamadas abaixo usam `POST /api/v1/agents/commands`, os headers
`Authorization: Bearer <accessToken>` e `Content-Type: application/json`.
O body REST contém `agentId`, `timeoutMs` e `command`; não envie um PayloadFrame
nem apenas o JSON-RPC diretamente à rota HTTP. Este exemplo usa uma chave de
idempotência já persistida pelo cliente para esta intenção de execução.

```json
{
  "agentId": "agente-exemplo",
  "timeoutMs": 30000,
  "command": {
    "jsonrpc": "2.0",
    "id": "io-run-1",
    "method": "agent.action.run",
    "params": {
      "client_token": "CREDENCIAL_LOCAL_DO_AGENTE",
      "action_id": "acao-exemplo",
      "trigger_id": "gatilho-remoto",
      "idempotency_key": "intencao-io-001",
      "io": {
        "version": 1,
        "mode": "faithful",
        "initial_input_base64": "b2kK",
        "close_input": false
      }
    }
  }
}
```

`b2kK` representa exatamente `oi\n`; a ponte não acrescenta newline. Ausência
de `initial_input_base64` significa nenhuma mensagem inicial; `""` é uma mensagem
vazia válida. `trigger_id` seleciona um gatilho remoto aprovado; pode ser omitido
quando o agente puder selecionar um único gatilho habilitado.

A resposta HTTP 200 usa `response.type="single"`, `response.success` e
`response.item.success`. Em sucesso, `response.item.result` contém o snapshot
completo, incluindo `execution_id`, `action_id`, `status` e `io` — não apenas um ID.
Use `io.next_input_sequence`, `io.initial_message_id` e, quando existente,
`io.close_message_id`; não invente IDs reservados. O [exemplo completo do snapshot](../plug_agente/remote_action_io_examples.md#capacidade-e-abertura)
mostra seus campos. Uma chave duplicada pode retornar a execução original terminal.
Para preflight, use `agent.action.validateRun` com os mesmos params; não inicia processo.

### 3. Enviar input adicional e consultar entrega

Suponha `execution_id="exec-exemplo"` e `next_input_sequence=1` retornados na
abertura. Aguarde a sessão ficar pronta. Serialize os envios e persista
message ID, sequência e bytes pretendidos antes de enviá-los.

```json
{
  "agentId": "agente-exemplo",
  "timeoutMs": 30000,
  "command": {
    "jsonrpc": "2.0",
    "id": "io-send-1",
    "method": "agent.action.sendInput",
    "params": {
      "client_token": "CREDENCIAL_LOCAL_DO_AGENTE",
      "execution_id": "exec-exemplo",
      "message_id": "mensagem-001",
      "sequence": 1,
      "data_base64": "AP+A"
    }
  }
}
```

`AP+A` representa os bytes `00 ff 80`. Exemplo completo do envelope de admissão
(requestId ilustrativo; metadados adicionais podem ser retornados):

```json
{
  "mode": "bridge",
  "agentId": "agente-exemplo",
  "requestId": "hub-send-1",
  "response": {
    "type": "single",
    "success": true,
    "item": {
      "id": "io-send-1",
      "success": true,
      "result": {
        "execution_id": "exec-exemplo",
        "message_id": "mensagem-001",
        "sequence": 1,
        "state": "accepted",
        "confirmed_bytes": 0,
        "next_input_sequence": 2,
        "stdin_state": "open"
      }
    }
  }
}
```

`accepted` é admissão durável, não escrita. Consulte sem repetir o envio:

```json
{
  "agentId": "agente-exemplo",
  "timeoutMs": 30000,
  "command": {
    "jsonrpc": "2.0",
    "id": "io-status-1",
    "method": "agent.action.getInputStatus",
    "params": {
      "client_token": "CREDENCIAL_LOCAL_DO_AGENTE",
      "execution_id": "exec-exemplo",
      "message_id": "mensagem-001"
    }
  }
}
```

O resultado tem o mesmo formato de recibo. `written` com `confirmed_bytes=3`
confirma entrega ao pipe, não consumo ou efeito de negócio. `writing` exige
aguardar/consultar; `unknown` exige reconciliação. `confirmed_bytes:null` nunca
deve ser convertido em zero. Não repetir automaticamente uma escrita incerta.

Feche stdin quando o protocolo do programa exigir EOF, usando a sequência
seguinte efetivamente retornada pelo agente:

```json
{
  "agentId": "agente-exemplo",
  "timeoutMs": 30000,
  "command": {
    "jsonrpc": "2.0",
    "id": "io-close-1",
    "method": "agent.action.closeInput",
    "params": {
      "client_token": "CREDENCIAL_LOCAL_DO_AGENTE",
      "execution_id": "exec-exemplo",
      "message_id": "fechamento-001",
      "sequence": 2
    }
  }
}
```

`closing` aguarda as escritas anteriores e impede novas entradas; `closed` é
EOF de stdin, não término do processo. Consulte o fechamento por seu message ID.

### 4. Ler stdout e stderr sem alterar bytes

Leia em paralelo com a entrada para não bloquear protocolos bidirecionais.
O cursor inicial é zero; long polling espera até 20 segundos dentro do orçamento
total de 30 segundos, reservando tempo para autorização e resposta.

```json
{
  "agentId": "agente-exemplo",
  "timeoutMs": 30000,
  "command": {
    "jsonrpc": "2.0",
    "id": "io-read-1",
    "method": "agent.action.readIo",
    "params": {
      "client_token": "CREDENCIAL_LOCAL_DO_AGENTE",
      "execution_id": "exec-exemplo",
      "after_sequence": 0,
      "max_bytes": 262144,
      "wait_ms": 20000
    }
  }
}
```

```json
{
  "mode": "bridge",
  "agentId": "agente-exemplo",
  "requestId": "hub-read-1",
  "response": {
    "type": "single",
    "success": true,
    "item": {
      "id": "io-read-1",
      "success": true,
      "result": {
        "execution_id": "exec-exemplo",
        "events": [
          {
            "sequence": 1,
            "type": "output",
            "stream": "stdout",
            "offset": 0,
            "data_base64": "AP+A"
          },
          {
            "sequence": 2,
            "type": "output",
            "stream": "stderr",
            "offset": 0,
            "data_base64": "YXZpc28K"
          }
        ],
        "next_sequence": 2,
        "terminal": false,
        "output_complete": false
      }
    }
  }
}
```

Decodifique cada `data_base64` em bytes e grave no stream indicado, respeitando
offsets. Não acrescente newline nem converta para texto durante reconstrução.
Após processar a página, persista cursor 2 e offsets dos dois streams; a próxima
chamada usa novo ID RPC e `after_sequence:2`. Página vazia mantém o cursor.
Uma página relida pode repetir eventos: deduplique por sequência/offset sem
duplicar bytes. Caracteres podem atravessar blocos; decodificação textual é opcional.

`process_exited` informa o exit code; `completed` informa fim da captura.
Só conclua a coleta após `completed`, verificando `output_complete` e eventual
falha. `terminal:true` isolado não prova que todos os eventos foram lidos.
stderr não implica falha, e exit code zero não corrige captura incompleta.

### 5. Erros HTTP e erros RPC são camadas diferentes

HTTP 200 não significa sucesso da ação: confira `response.item.success`.
Quando falso, leia `response.item.error.code` e `.data`. O código específico do
agente costuma estar em `data.failure_code`; erros do hub podem usar `data.code`.
Preserve diagnostic_id/correlation_id e a orientação de recuperação disponível,
sem registrar conteúdo ou mensagens nativas sensíveis. Veja os
[exemplos de erros RPC](../plug_agente/remote_action_io_examples.md#3-bridge-failure-examples).

Uma falha HTTP do hub usa outro envelope. Exemplo de resposta HTTP 503 após
possível dispatch; os metadados disponíveis dependem do ponto da falha:

```json
{
  "success": false,
  "message": "Action outcome is unknown",
  "code": "ACTION_OUTCOME_UNKNOWN",
  "requestId": "hub-run-1",
  "error": {
    "code": "ACTION_OUTCOME_UNKNOWN",
    "message": "Action outcome is unknown",
    "details": {
      "retryable": false,
      "outcome_unknown": true,
      "phase": "await_response",
      "origin": "hub",
      "recovery": "reconcile_execution"
    }
  }
}
```

| Situação                                            | Ação do consumidor                                                                |
| --------------------------------------------------- | --------------------------------------------------------------------------------- |
| HTTP 401 do hub                                     | Renovar login; não reenviar mutação automaticamente                               |
| Credencial/allowlist/aprovação recusada pelo agente | Corrigir autorização local; renovar JWT do hub não resolve essa credencial        |
| Capacidade ou fila cheia antes de admissão          | Respeitar espera informada; confirmar não admissão antes de decidir novo envio    |
| Timeout, desconexão, resposta inválida após envio   | Consultar execução/mensagem original; não presumir ausência de efeitos            |
| Entrega parcial ou `unknown`                        | Preservar bytes confirmados e reconciliar efeitos com o programa                  |
| `OUTPUT_EXPIRED`                                    | Informar expiração; não executar novamente para recriar saída                     |
| Limite de saída, disco cheio ou captura incompleta  | Preservar prefixo disponível e diagnóstico; verificar término e intervenção local |

O cliente de referência não faz retries. Ele preserva códigos e metadados seguros
em `ActionIoClientError`; JSON/UTF-8 inválido gera `INVALID_HTTP_JSON`, e falhas
de cleanup não substituem a causa primária.

### 6. Retomar após interrupção HTTP

REST não exige uma sessão socket do consumidor. Abortar uma leitura HTTP não
cancela o processo. Reabra a conexão, renove apenas as credenciais necessárias e
continue consultando os mesmos IDs. Permissões atuais continuam sendo verificadas.

Se a resposta de `run` se perdeu, procure pela ação e chave originais:

```json
{
  "agentId": "agente-exemplo",
  "timeoutMs": 30000,
  "command": {
    "jsonrpc": "2.0",
    "id": "io-find-1",
    "method": "agent.action.findExecution",
    "params": {
      "client_token": "CREDENCIAL_LOCAL_DO_AGENTE",
      "action_id": "acao-exemplo",
      "idempotency_key": "intencao-io-001"
    }
  }
}
```

```json
{
  "mode": "bridge",
  "agentId": "agente-exemplo",
  "requestId": "hub-find-1",
  "response": {
    "type": "single",
    "success": true,
    "item": {
      "id": "io-find-1",
      "success": true,
      "result": { "found": true, "execution_id": "exec-exemplo" }
    }
  }
}
```

Se um envio perdeu a resposta, consulte `getInputStatus` com seu message ID.
Para conferir o estado da execução recuperada:

```json
{
  "agentId": "agente-exemplo",
  "timeoutMs": 30000,
  "command": {
    "jsonrpc": "2.0",
    "id": "io-get-1",
    "method": "agent.action.getExecution",
    "params": { "client_token": "CREDENCIAL_LOCAL_DO_AGENTE", "execution_id": "exec-exemplo" }
  }
}
```

Se uma leitura foi interrompida, repita `readIo` a partir do último cursor
persistido, deduplicando eventos já gravados. `found:false` com
`reason:not_found_in_retention_window` não prova que nunca houve execução.
Retenção de saída: 24 horas após término; deduplicação: pelo menos três dias.
Não reutilize chaves. Reinício do agente não restaura pipes nem repete entrada.

### Limites e implementação de referência

- Bloco de entrada: até 64 KiB decodificados; página: até 256 KiB/256 eventos.
- Entrada + saída acumuladas: até 64 MiB por execução; não é limite por chamada.
- Uma leitura pendente por execução/identidade; mantenha controle e entrada disponíveis.
- Não envie mutações em batch; use chamadas individuais com IDs RPC distintos.

Use [ActionIoReferenceClient](../snippets/action_io_reference_client.ts) com
[createRestActionIoTransport](../snippets/action_io_rest_transport.ts), endpoint
completo `/api/v1/agents/commands`, callback do Bearer e callback da credencial
local. Esses módulos são exemplos TypeScript para uso a partir do checkout,
não um SDK publicado. O chamador mantém sequências/cursor duráveis e serializa
envios. Consulte o [contrato e evidências ponta a ponta](../plug_agente/remote_action_io_specification.md).

## Chunks colunares do agente (profile 2.11.2)

O hub aceita o `columnar` opcional já emitido pelo agente, inclusive com
`rows: []`, e reconstrói row maps antes de contar, armazenar ou materializar
o resultado. `rows` não vazio prevalece, sem concatenar a cópia colunar.
Tipos aceitos: `int32`, `int64`, `float64`, `object`; nomes, nulos, valores e
ordem seguem o codec do agente. Contagem, vetores e os limites existentes de
linhas/bytes são verificados antes da expansão. Conteúdo inválido usa o
encerramento de stream e os erros existentes.

Para manter a precisão nas células SQL, o agente deve enviar inteiros fora de
`[-9007199254740991, 9007199254740991]` como texto decimal, inclusive nos
vetores `int64`. O hub preserva essas strings, nulos, datas ISO e binários em
Base64. Use nomes únicos antes de formar os mapas de linhas. Com agentes
legados, prefira aliases explícitos e conversão de inteiros grandes em texto
na projeção. Nomes repetidos podem sobrescrever valores e o processamento
JSON de números fora da faixa segura pode arredondá-los. O hub não reescreve
a consulta. A compressão gzip opcional mantém as verificações de assinatura,
tamanho e razão de descompressão.

Consumidores REST continuam recebendo os mesmos envelopes e `rows`, sem
`columnar`. O terminal status e os limites agregados de materialização não
mudam. Bytes recebidos e bytes normalizados são contabilizados separadamente;
o buffer/materialização usam o tamanho da representação expandida. Assinatura
é verificada antes da transformação. Socket relay e `agents:command` seguem
a mesma normalização, com reencode e assinatura pelo pipeline existente.

## Endpoint relacionado: GET /api/v1/agents

Lista os agentes **registrados** no namespace `/agents` (nao apenas conectados).
Requer `Authorization: Bearer <token>`. Em ambiente nao-producao, a resposta inclui
`_diagnostic.socketConnectionsInAgentsNamespace` (conexoes brutas no namespace) para
ajudar a debugar quando o agente conecta mas nao emite `agent:register` corretamente.

## Objetivo

Este guia cobre a ponte REST e o canal legado `agents:*`. Consulte as
[regras de acesso](client_agent_business_rules.md) para aprovação, revogação e
autorização por identidade. O [índice](../README.md) reúne os demais guias.

## Como ler este documento

Com `SWAGGER_ENABLED=true`, use `GET /docs/` para navegar pelas rotas.
`GET /openapi.json` e `GET /docs.json` retornam o mesmo OpenAPI e o mesmo
`ETag`. O contrato consumido pelo MCP seleciona operações desse documento.

### Contrato versionado do plug_mcp

O [contrato REST 2.7.0](../../contracts/plug-mcp-rest-v2.json) informa a versão em
`x-rest-contract-version` no OpenAPI. `info.version` identifica o pacote da API.
Para identificar um build, defina `BUILD_REVISION` com o SHA Git de 40 caracteres
hexadecimais minúsculos. O campo público `x-build-revision` é omitido sem valor válido.

Em `GET /client/me/agents/{agentId}`, o campo `agent.capabilityScope` distingue
`local` (conexão observada nesta réplica), `remote` (presença no cluster sem registro
local) e `offline` (sem presença observada). Só uma conexão local informa
`sourceDiscovery` como 1 ou nulo. Quando a presença for remota, confirme a afinidade
da requisição com a réplica do agente antes de diagnosticar falta de suporte.
O detalhe não autoriza reenviar comandos com resultado incerto.

Desde 2.5.0, o detalhe local pode informar `sqlReadOnly: 1` e
`sqlDescribeQuery: 1` de forma independente. Ausência ou valor diferente de 1
não confirma suporte. Veja [consultas protegidas](#consultas-protegidas).

A versão 2.6.0 acrescenta `sqlGuardedPagination: 1` e `sqlDescribeQueryParams: 1`
como sinais opcionais da sessão local. A bridge genérica preserva a paginação
PostgreSQL anterior. [Datasets](../integrations/datasets.md) exige a paginação
protegida e mantém credenciais separadas. O resultado de `client_token.getPolicy`
preserva `insert` quando explícito e sua ausência nas políticas antigas. O hub
não deduz permissões de escrita a partir de `update`.

A versão 2.7.0 acrescenta `firstOnly` ao pedido inicial e o filtro exato
`agentId` à lista do Client. O histórico informa `revision`, `publicRef`,
`roundId`, `hasAccess`, `canReopen` e `retryAfter`. O console também usa as
[rotas de gestão](management_mcp.md#pedidos-de-acesso-no-console) para reenvio,
reabertura e decisão pelo proprietário.

Para `GET /me/agents`, `GET /users/{userId}/agents` e `GET /agents`, envie
`page` e `pageSize` para obter os dois valores e `total` junto de `agents` e
`count`. Sem parâmetros de paginação, o formato legado continua válido.

O contrato mantém as extensões introduzidas em 2.3.0, incluindo
`agent.action.listAvailable` e variantes protegidas de ações e lotes na união de comandos. A versão anterior
[1.15.0](../../contracts/plug-mcp-rest-v1.json) permanece disponível.
Os números 1.x nas seções de persona-v2 indicam quando cada extensão foi
introduzida. O [perfil do agente](../../src/shared/constants/agent_transport_contract.ts)
segue em `plug-jsonrpc-profile/2.11.2`.

1. Altere os validadores e o OpenAPI na origem. O [gerador](../../scripts/generate-plug-mcp-contract.ts)
   produz o contrato a partir desses schemas.
2. Para uma adição pública, incremente a versão minor no gerador. Se usar
   `PLUG_MCP_CONTRACT_VERSION` durante a revisão, mantenha o valor padrão
   sincronizado para a CI reproduzir o resultado.
3. Rode `npm run contract:generate`. Revise as diferenças e, para adições
   públicas, rode também `npm run contract:baseline` para registrar a nova
   superfície no [baseline](../../contracts/plug-mcp-rest-v2.compatibility.json).
4. Execute `npm run contract:check` e `npm run test:contract`. A verificação
   compara o artefato gerado e detecta mudanças em operações, status,
   respostas e restrições de entrada.

Remoções e restrições incompatíveis exigem um novo major, revisão explícita
com `--accept-breaking` e artefatos paralelos. Os scripts atuais selecionam
`--major=2`. Preserve os arquivos dos majors anteriores.

### Erros e fases do handshake Socket

Fases tipicas (apos o TCP/WebSocket do Socket.IO):

1. **Middleware de namespace** (`/agents` ou `/consumers`): valida JWT, `role` e conta activa. Falhas aqui aparecem ao cliente como **`connect_error`** (nao chega `connection`).
2. **Handler `connection`**: entra em salas de identidade (`agent:principal:{sub}` em `/agents` quando ha `sub`; em `/consumers` salas de principal, `client:{id}` e `consumer:client-agent:*` para agentes aprovados). Falha ao entrar nas salas → hub emite **`app:error`** (ex.: codigo `ROOM_JOIN_FAILED` em `/agents`, `CONSUMER_SOCKET_INITIALIZATION_FAILED` em `/consumers`) e **`disconnect`**.
3. **`connection:ready`**: emitido **depois** das salas de identidade estarem aplicadas no mesmo processo; o payload e normalmente um **`PayloadFrame`** (ver `SOCKET_CONNECTION_READY_COMPAT_MODE` / `docs/socket/socket_relay_protocol.md`). O cliente deve tratar `connection:ready` como sinal de sessao pronta para o protocolo de aplicacao (`agent:register`, `agents:command`, `relay:*`, etc.). No namespace `/consumers`, `relay.batch.enabled` e `relay.batch.maxItems` no payload lógico anunciam a configuração efetiva da instância conectada.

Outros **`app:error`** relevantes: ligacao ao namespace padrao `/` (codigo `NAMESPACE_DEPRECATED`) antes do disconnect.

Isto e independente da [matriz oficial de paridade do bridge](#matriz-oficial-de-paridade-do-bridge): o Socket **nao** duplica a API REST completa (auth, catalogo, CRUD, metricas HTTP continuam em REST).

### REST vs Socket no consumer (mesmo comando, canais diferentes)

- HTTP (`POST /api/v1/agents/commands`) e `agents:command` compartilham `executeAgentCommand`. O relay usa `relay:rpc.request` e `dispatchRelayRpcToAgent` no contexto da conversa.
- O cliente pode usar **apenas REST** (sem abrir Socket de consumer), **apenas Socket**, ou **misturar** (ex.: login e `GET /agents` por HTTP e comandos por Socket).
- **Streaming**: no REST, o hub **nao** envia chunks progressivos ao cliente HTTP; quando o agente devolve `stream_id`, o servidor **materializa** o stream por dentro e responde com **um** JSON final. Para chunks em tempo real e `stream_pull`, usar o canal Socket (legado ou relay). Ver `docs/PROJECT_OVERVIEW.md` e `docs/performance/performance_hub_agent.md`.

#### Matriz de decisao de canal (operacao)

| Cenario                                         | Canal recomendado                              | Motivo                                                    |
| ----------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------- |
| Consulta curta/ocasional, cliente sem Socket    | REST `POST /agents/commands`                   | Integracao simples, custo operacional menor               |
| Resultado grande (`stream_id`) e baixa latencia | `relay:rpc.request` com `prefer_db_streaming`  | Evita materializacao REST e reduz RAM no hub              |
| Necessidade de progresso em tempo real          | `relay:*` ou `agents:*`                        | Chunks e `stream_pull` no consumer                        |
| Carga alta e continua por consumer              | `relay:*`                                      | Melhor controle de backpressure e isolamento por conversa |
| Inserts em massa                                | `sql.bulkInsert` por Socket ou REST controlado | Mede throughput real sem simular linha a linha            |

Regra pratica: se o mesmo fluxo gera streams grandes repetidamente, migre para
Socket/relay em vez de aumentar apenas limites de materializacao no REST.
Clientes/SDKs podem usar o helper de referencia em
[`docs/snippets/agent_command_performance_options.ts`](../snippets/agent_command_performance_options.ts)
para ativar `prefer_db_streaming` e `max_parallel_read_only_batch_items` sem
espalhar heuristicas inconsistentes.

#### Matriz oficial de paridade do bridge

O Socket **nao** duplica a API REST inteira. REST continua sendo o canal para
bootstrap, auth, catalogo, CRUD/admin, health HTTP e metricas. A paridade abaixo
vale apenas para o bridge de comandos (`POST /api/v1/agents/commands`).

| Recurso do bridge                                               | REST `POST /agents/commands`  | Socket `agents:command`        | Socket `relay:*`                                                                         |
| --------------------------------------------------------------- | ----------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------- |
| `sql.execute`                                                   | Sim                           | Sim                            | Sim                                                                                      |
| `sql.describeQuery` e `sql.execute` com `read_only: true`       | Individual, réplica local     | Individual, réplica local      | Individual com capacidade negociada                                                      |
| `sql.executeBatch`                                              | Sim                           | Sim                            | Sim, apenas request unico que pode chamar o metodo; nao batch JSON-RPC no envelope relay |
| `sql.bulkInsert`                                                | Sim                           | Sim                            | Sim                                                                                      |
| `sql.cancel`                                                    | Sim                           | Sim                            | Sim                                                                                      |
| `rpc.discover`                                                  | Sim                           | Sim                            | Sim                                                                                      |
| `agent.getHealth`                                               | Sim                           | Sim                            | Sim                                                                                      |
| `agent.getProfile`                                              | Sim                           | Sim                            | Sim                                                                                      |
| `agent.action.*` (run, validateRun, cancel, getExecution)       | Sim                           | Sim                            | Sim                                                                                      |
| [I/O fiel](#fluxo-rest-completo-de-io-fiel)                     | Com I/O v1                    | Com I/O v1                     | Com I/O v1                                                                               |
| [Catálogo de ações](#agentactionlistavailable)                  | Com I/O e catálogo v1         | Com I/O e catálogo v1          | Com I/O e catálogo v1                                                                    |
| `sql.describeSource` e `sql.describeSchema`                     | Com capacidade negociada      | Com capacidade negociada       | Com capacidade negociada                                                                 |
| [Operações SQL](#persona-v2-sql-operation-contract-in-progress) | Com `sqlOperations` v1        | Com `sqlOperations` v1         | Com `sqlOperations` v1                                                                   |
| `client_token.getPolicy`                                        | Sim                           | Sim                            | Sim                                                                                      |
| Batch JSON-RPC (`command: []`)                                  | Sim, ate 32 itens             | Sim, mesmo schema              | Nao no envelope unary; use `relay:rpc.request.batch` (gated)                             |
| Notification (`id: null`)                                       | Sim                           | Sim                            | Nao, por desenho                                                                         |
| `timeoutMs`                                                     | Sim                           | Sim                            | Usa timeout do relay por request                                                         |
| `pagination` no body                                            | Sim, para `sql.execute` unico | Sim, mesmo schema              | Nao no envelope relay; use params/options do comando                                     |
| `payloadFrameCompression`                                       | Sim                           | Sim                            | Sim no envelope `relay:rpc.request`                                                      |
| Streaming progressivo ao cliente                                | Nao, REST materializa         | Sim, `agents:command_stream_*` | Sim, `relay:rpc.*`                                                                       |
| Idempotencia forte por retry de cliente                         | Nao                           | Nao                            | Sim, via `client_request_id` por conversa                                                |

`relay:rpc.request` (unary) rejeita batch JSON-RPC e notification de forma
intencional: cada request precisa ser correlacionavel. Para N requests no mesmo
envelope consumer, use `relay:rpc.request.batch` (gated). Lista canónica de
metodos: `agent_bridge_parity.ts` + OpenAPI `GET /docs`.

A matriz tambem existe como contrato executavel em
`src/shared/constants/agent_bridge_parity.ts` e
`tests/contract/agent_bridge_parity.contract.test.ts`; qualquer novo metodo do
bridge deve atualizar os dois lados.

Alternativa em tempo real: consumers podem conectar ao namespace `/consumers`
e emitir `agents:command` com o mesmo payload. A resposta inicial chega em
`agents:command_response`. Quando a execucao entra em streaming, os chunks
chegam em `agents:command_stream_chunk` e o encerramento em
`agents:command_stream_complete`. Para controle de fluxo (backpressure), o
consumer envia `agents:stream_pull` e recebe `agents:stream_pull_response`.

No evento `agents:command`, use `clientRequestId` opcional no corpo lógico para
correlacionar a resposta, inclusive em notificações (`id: null`) e arrays JSON-RPC.
Envie uma string não vazia de até 128 unidades UTF-16, única entre os pedidos em voo.
O hub ecoa o valor exato em `agents:command_response`, inclusive em erros com corpo
decodificável e identificador válido. O `requestId` continua sendo o do hub.
Só o identificador interno participa do roteamento. Os IDs dos itens do lote e
os eventos de stream mantêm o contrato anterior. Um frame ilegível não fornece
correlação confiável.

Clientes que omitem o campo mantêm o formato anterior. Para versões do Node que
copiavam o mesmo ID longo em `command.id`, `requestId` e `clientRequestId`, o hub
ignora apenas o eco externo acima do limite. Outros identificadores externos
inválidos geram erro de validação. Para conversar com hubs sem eco, prefira uma
sondagem `rpc.discover` com ID próprio não nulo e confira a correlação da resposta.

Para modo chat-like com conversa isolada (`relay:*`) e `PayloadFrame` tambem no
namespace `/consumers`, consulte `docs/socket/socket_relay_protocol.md`.

No canal `/consumers` legado (`agents:*`):

- **Outbound** (hub → consumer): respostas e stream usam **`PayloadFrame`** por
  defeito (`SOCKET_AGENTS_COMMAND_COMPAT_MODE`, default `payload_frame`).
- **Inbound** (consumer → hub): `agents:command` / `agents:stream_pull` aceitam
  plain JSON **ou** `PayloadFrame` durante a janela de transicao.
- O enlace hub ↔ `/agents` continua sempre em `PayloadFrame` (`cmp: gzip|none`).

Detalhe de migracao e helpers de decode:
[`socket_client_sdk.md`](../socket/socket_client_sdk.md) ("Migração PayloadFrame no bridge legado")
e `docs/configuration.md`.

> Escopo deste documento: ponte REST (`POST /api/v1/agents/commands`) e canal
> Socket legado (`agents:*`). O modo relay (`relay:*`) e documentado a parte.
> **Compatibilidade com plug_agente:** O agente deve conectar ao namespace `/agents`
> (por exemplo, `io("/agents")`). Conexoes no namespace padrao `/` sao rejeitadas com
> `app:error` (code `NAMESPACE_DEPRECATED`) e desconectadas. O token deve ter `role` em `SOCKET_AGENT_ROLES`
> (default: `agent`). Consumers usam `role` em `SOCKET_CONSUMER_ROLES` (default: `user`, `admin`, `client`).

### Ownership automatica do agente

O login emite o token. O primeiro registro válido estabelece a
[propriedade do agente](client_agent_business_rules.md#21-fluxo-de-ownership-automatica-do-agent).
Para trocar de instalação, siga a [recuperação do ID original](../runbooks/agent_installation_recovery.md).

### Falhas de `agent:register` ate o ownership ser criado

Toda rejeicao do `agent:register` no hub sai pelo evento dedicado
`agent:register_error` em **JSON puro** (NAO `PayloadFrame`), com o shape
`{ code, reason, message, details? }`. O campo opcional `details` e um objeto
livre (ex. `{ code: "same_agent_session_active" }` quando `reason = session_active`).
O agente usa `reason` para decidir entre
**reagendar** o registo (`transient_failure`, `rate_limited`) ou **forcar
reconexao** (demais valores).

| `reason`                | Codigo   | Causa tipica                                                                                                               |
| ----------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------- |
| `invalid_payload`       | `-32009` | `PayloadFrame` nao decodifica (encoding, signature, tamanho)                                                               |
| `invalid_request`       | `-32600` | Schema zod do `agent:register` falhou (capabilities incompleto, etc.)                                                      |
| `authentication_failed` | `-32001` | Token sem `agent_id` ou divergente do `agentId` enviado                                                                    |
| `unauthorized`          | `-32002` | `agentId` ja pertence a outro `User` (`AGENT_ALREADY_LINKED`) ou outro bloqueio de ownership                               |
| `session_active`        | `-32014` | Sessão ativa no processo ou reserva de instalação ainda vigente. Confira a sessão anterior antes de tentar outro registro. |
| `rate_limited`          | `-32013` | Rajada de `agent:register` por `(userId, agentId)` quando `SOCKET_AGENT_REGISTER_RATE_LIMIT_*` > 0                         |
| `transient_failure`     | `-32603` | Falha temporaria do hub que justifica retry                                                                                |
| `internal_error`        | `-32603` | Erro inesperado nao categorizado                                                                                           |

A [política de sessão](../configuration.md#sessão-limites-de-registro-e-perfil)
pode permitir a substituição de uma sessão de versão zero, com evento
`agent:session.superseded` em JSON puro antes da desconexão na opção
`takeover_disconnect_previous`. Uma instalação recuperada preserva sua reserva
mesmo quando o socket anterior pertence a outra réplica. Confira o
[prazo da reserva](../runbooks/agent_installation_recovery.md#antes-de-começar).

Implementacao: `src/presentation/socket/hub/handshake/agent_register_error.ts`. Cada
emissao e logada como `agent_register_error_emitted` com `socketId`, `code`,
`reason`, `message`, `details` (quando presente) e contexto (sem PII).

As regras completas de ownership, `ClientAgentAccess`, aprovacao por owner,
revogacao e autorizacao entre REST e Socket vivem em
`docs/api/client_agent_business_rules.md`.

### Autenticação em `/agents`

Mantenha `SOCKET_AGENT_ROLES=agent` por padrão. Obtenha o token em
`POST /api/v1/auth/agent-login` antes de conectar ao namespace `/agents`.
Após [recuperar a instalação](../runbooks/agent_installation_recovery.md),
inclua `installationId` e `installationSecret` em cada login do agente.

A opção `agent,user` é temporária para compatibilidade com integrações
legadas. Não amplie os papéis para resolver falhas de credencial. Consulte o
[guia de migração dos namespaces](../plug_agente/migracao_plug_agente_namespaces.md).

## Fluxo resumido

```
Consumer (HTTP) -> plug_server (REST) -> plug_server (Socket bridge) -> plug_agente (/agents)
                                                                     <-
Consumer (HTTP) <- plug_server (REST) <- plug_server (Socket bridge) <-
```

1. Consumer envia `POST /api/v1/agents/commands` com Bearer token.
2. Middleware `requireAuth` valida JWT do consumer.
3. Middleware `validateRequest` valida o body com `agentCommandBodySchema`.
4. Controller aplica paginacao em `command.params.options` quando presente.
5. O agente ja deve ter concluido `agent:register`, que tambem e o ponto em que o
   ownership oficial do agente e confirmado no servidor.
6. Bridge localiza o agente no registry, gera ou reutiliza `requestId`,
   empacota o comando em `PayloadFrame` e emite `rpc:request`.
   O envio exige [prontidão na sessão atual](../configuration.md#registro-e-prontidão-do-agente).
   Com `protocolReadyAck`, aguarde `agent:ready`.
7. Bridge aguarda `rpc:response` (timeout efetivo: veja `timeoutMs` abaixo).
8. Para `sql.execute` individual pelo REST, o agente pode enviar `rpc:chunk`
   e até `rpc:complete` antes de `rpc:response`. Para agregar as linhas, o hub
   reserva uma vaga de stream somente para o pedido já despachado ao mesmo
   socket. O hub exige `request_id` e `stream_id` correspondentes nos eventos
   antecipados, inclusive em modo `warn` ou `off`. Só entrega as linhas após
   confirmar o ID do pedido e o `result.stream_id` na resposta e validar a
   conclusão. Essa ordem não habilita streaming em consultas protegidas.
   O prazo original continua valendo. Desconexão, cancelamento, expiração
   ou erro descartam a agregação sem reenviar SQL.

   Se o primeiro evento for `rpc:complete` com `terminal_status` igual a
   `aborted` ou `error`, o hub não reserva vaga nem solicita blocos. Aguarda
   o erro JSON-RPC do mesmo pedido e o preserva no envelope HTTP 200, mesmo
   quando outra consulta ocupa a única vaga. O cliente deve verificar
   `response.item.error` antes de ler o resultado. Outra conclusão, blocos
   posteriores ou uma resposta de sucesso após a falha invalidam o pedido.
   A ausência da resposta até o prazo mantém a falha de transporte.

   Se o agente reservar a vaga **antes de abrir a consulta ODBC**, uma recusa
   de capacidade chega diretamente em `rpc:response`, sem blocos ou terminal.
   O hub mantém HTTP 200 e `response.item.success: false`. Para identificar
   esse caso, confira **juntos** `error.code: -32102`,
   `error.data.reason: "sql_execution_failed"` e
   `error.data.subreason: "stream_capacity_exceeded"` no item. A categoria é
   `sql` e `retryable` é `false`. O hub não envia `Retry-After` para essa
   recusa nem reenvia o SQL. Outras falhas SQL também podem usar `-32102`.
   Agentes antigos podem informar `-32105` após um terminal abortado. Esse
   código também cobre resultados grandes demais e, sozinho, não identifica
   falta de vaga. O limite de requisições por tempo continua usando `-32013`.

   A resposta de abertura ou o primeiro bloco antecipado inicia uma única
   janela de créditos. Uma conclusão antecipada sem blocos dispensa o pull.
   O hub envia `rpc:stream.pull` com
   `window_size` baseado em `SOCKET_REST_STREAM_PULL_WINDOW_SIZE`, sempre
   limitado por `SOCKET_REST_STREAM_PULL_MAX_WINDOW_SIZE` e tambem **clampado**
   pelo menor teto anunciado pelo agente (`recommendedStreamPullWindowSize` /
   `maxStreamPullWindowSize`), depois novo pull apenas quando os creditos chegam a
   zero (cada `rpc:chunk` consome um), reduzindo round-trips sem violar
   backpressure do agente. Acumula `rpc:chunk` ate `rpc:complete` e devolve **uma**
   resposta JSON-RPC com todas as `rows`. O hub soma as linhas iniciais e as
   dos blocos, valida `total_rows` e atualiza `row_count` quando numérico.
   Se ausente ou nulo, o campo permanece assim. O resultado conserva
   `returned_rows`, `truncated` e `effective_max_rows` do agente. O agente
   indica o truncamento no resultado inicial. O hub não acrescenta
   `max_rows` quando o cliente o omite. Lacunas ou repetições de índices
   e contagens finais divergentes impedem o sucesso. Não repita SQL por
   falha de entrega ou de confirmação. Se o `rpc:complete` vier com
   `terminal_status` (`aborted` ou `error`), ou se `rpc:chunk` / `rpc:complete`
   chegarem com `PayloadFrame` invalido mas `requestId` identificavel, o bridge
   **falha** a request REST com `503` em vez de materializar stream parcial como
   sucesso ou esperar apenas por timeout.
   Orçamento operacional: `SOCKET_REST_SQL_STREAM_MATERIALIZE_MAX_ROWS` (por defeito
   **1_000_000**; `0` desativa o teto de linhas) e opcionalmente
   `SOCKET_REST_SQL_STREAM_MATERIALIZE_MAX_CHUNKS` (`0` = sem limite de frames `rpc:chunk`).
   Os streams iniciados antes da resposta usam os mesmos limites de linhas,
   blocos e bytes expandidos desde o primeiro bloco. Nessa ordem, cada
   limite configurado como zero usa o valor de proteção correspondente
   (1.000.000 de linhas, 100.000 blocos ou 256 MiB).
   Se o agregado exceder o limite, o hub responde **`503`** de imediato, incrementa métricas
   `plug_rest_sql_stream_materialize_*_limit_exceeded_total` e recomenda o canal **Socket** para streams grandes.
9. Serializer normaliza a resposta JSON-RPC para formato HTTP.
10. Controller retorna `200` com a resposta normalizada.

## Autenticacao

| Header          | Obrigatorio | Descricao                                  |
| --------------- | ----------- | ------------------------------------------ |
| `Authorization` | sim         | `Bearer <access_token>` emitido pelo login |

O token e validado por `requireAuth` antes de qualquer processamento.

### OpenAPI (Swagger)

Os schemas em `src/presentation/docs/swagger.ts` (componentes em `src/presentation/docs/swagger/`: `error_schemas.ts`, `socket_event_schemas.ts`, `auth_schemas.ts`, `bridge_schemas.ts`, `agent_catalog_schemas.ts`) usam os **mesmos tetos** que o validador Zod (`agent_command.ts`): `options.timeout_ms` e `sql.executeBatch` `options.timeout_ms` ate **300000** ms; `options.max_rows` ate **1000000**; `options.page_size` e `pagination.pageSize` ate **50000**; `sql.bulkInsert` ate `AGENT_SQL_BULK_INSERT_MAX_ROWS` linhas e `AGENT_SQL_BULK_INSERT_MAX_JSON_BYTES` bytes UTF-8 serializados em `params`. A rota `POST /api/v1/agents/commands` inclui exemplos para paginacao no body, `execution_mode: preserve`, `prefer_db_streaming`, `sql.bulkInsert`, `agent.getProfile`, `client_token.getPolicy`, `sql.cancel` e `rpc.discover`.

## Request body

Para correlacionar uma chamada com a [auditoria individual](../observability/observability.md#auditoria-individual-de-comandos),
prefira um UUID em `command.id`. Um erro JSON-RPC pode acompanhar HTTP 200.

### Campos de primeiro nivel

| Campo                     | Tipo                                  | Obrigatorio | Restricoes        | Descricao                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------- | ------------------------------------- | ----------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentId`                 | string                                | sim         | nao vazio         | UUID do agente conectado                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `command`                 | object \| array                       | sim         | JSON-RPC 2.0      | Comando unico ou batch JSON-RPC (max 32)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `timeoutMs`               | number                                | nao         | 1..360000         | Espera do bridge (`computeBridgeWaitTimeoutMs`): `max` entre o valor do body (ou default **30000** ms, alinhado a `SOCKET_RELAY_REQUEST_TIMEOUT_MS` / `BRIDGE_DEFAULT_WAIT_TIMEOUT_MS`) e, para `sql.execute` / `sql.executeBatch`, o maior `options.timeout_ms` do comando + **5000** ms; teto **360000** ms (`AGENT_TIMEOUT_MS_LIMIT` + **60000** ms; ver `command_transformers.ts`)                                                                                                                                                                                                                                                                            |
| `pagination`              | object                                | nao         | regras combinadas | Paginacao injetada em `command.params.options`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `payloadFrameCompression` | `"default"` \| `"none"` \| `"always"` | nao         | —                 | Politica de gzip do **PayloadFrame** que o hub emite no `rpc:request` para o agente (alinhado a `socket_communication_standard.md` / `socketio_client_binary_transport.md` do plug_agente). `default`: limiar 4096 bytes, modo **automatico** — gzip so se o bloco comprimido for **menor** que o JSON UTF-8 bruto e nao exceder a razao maxima de inflacao negociada; caso contrario `cmp: none`. `none`: nunca gzip. `always`: modo **sempre GZIP** — prefere gzip sempre que o payload couber no limite de entrada, mesmo se nao reduzir tamanho, mas cai para `cmp: none` quando o frame violaria a razao maxima de inflacao. Nao altera respostas do agente. |
| `requestServerTimings`    | boolean                               | nao         | —                 | Opt-in para fases de latencia por request. Quando `true`, o hub anexa `serverTimings: { schemaVersion, phasesMs }` no envelope de resposta — ver "Server-side phase diagnostics" abaixo. Aplicavel a **REST** (`POST /api/v1/agents/commands`) e ao **Socket `agents:command`**. Forca a sessao de trace mesmo com `BRIDGE_LATENCY_TRACE_ENABLED=false`; persistencia em DB continua amostrada.                                                                                                                                                                                                                                                                   |

### `command` (discriminated union por `method`)

O campo `command` segue o contrato JSON-RPC 2.0. O `method` determina o schema
de `params`.

#### Campos comuns a todos os metodos

| Campo     | Tipo                     | Obrigatorio | Default | Descricao                       |
| --------- | ------------------------ | ----------- | ------- | ------------------------------- |
| `jsonrpc` | `"2.0"`                  | nao         | `"2.0"` | Versao do protocolo             |
| `method`  | string                   | sim         | -       | Metodo RPC (ver metodos abaixo) |
| `id`      | string \| number \| null | nao         | -       | Identificador do request        |
| `meta`    | object                   | nao         | -       | Metadados de rastreabilidade    |

Comportamento do `id` nesta API:

- **`id` omitido:** o servidor gera um **UUID** antes de encaminhar ao agente e **aguarda**
  `rpc:response` (HTTP `200` com resultado normalizado). O valor gerado e o `id` JSON-RPC
  no fio com o agente (o `requestId` do envelope HTTP costuma coincidir com esse `id` em
  comando unico).
- **`id: null`:** trata-se de **notification** JSON-RPC: encaminha ao agente, **nao** registra
  pending e **nao** aguarda `rpc:response`. Comando unico com `id: null`, ou batch em que **cada**
  item tem `id: null`, faz a rota retornar HTTP `202 Accepted` (sem corpo de resultado JSON-RPC).
- **`id` string ou number:** correlacao normal; o valor e repassado ao agente (com metadados
  de bridge em `meta`).

### Hub (REST / `agents:command`) vs agente direto (Socket no /agents)

No **padrao JSON-RPC 2.0 puro**, request **sem** `id` costuma ser tratado como **notification**
(no fio direto com o `plug_agente`, conforme documentacao do agente).

Neste **hub** (`POST /api/v1/agents/commands` e evento Socket `agents:command` no namespace
`/consumers`), a semantica e **estendida** para UX do integrador:

| Onde                                        | `id` omitido                                                                            | `id: null`                                                   |
| ------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| **Hub plug_server**                         | servidor gera UUID e aguarda resposta (`200` / `agents:command_response` com resultado) | notification (`202` ou resposta tipo notification no Socket) |
| **Agente direto** (contrato do plug_agente) | notification (sem resposta JSON-RPC)                                                    | notification                                                 |

Para comandos unitarios com `id` string/number, o hub mantem um guard process-local de
2 minutos por `agentId + tipo_do_id + valor_do_id`. Repetir o mesmo `command.id`
nessa janela nao gera novo `rpc:request` para o agente: o REST continua retornando
HTTP `200` com envelope bridge normal e `response.item.error.code = -32014`
(`error.data.reason = "replay_detected"`); no Socket, o mesmo erro aparece em
`agents:command_response.response.item.error`.

O **relay** (`relay:rpc.request`) continua com modelo proprio: o frame usa `id` interno gerado
pelo servidor; o `id` do cliente vira `meta.client_request_id` para idempotencia (ver
`docs/socket/socket_relay_protocol.md` / `socket_client_sdk.md`).

Quando presentes, `api_version` e IDs de texto devem conter algum caractere além de espaços. O hub preserva o valor do ID JSON-RPC válido. Um ID composto só de espaços é inválido e nunca equivale a `null`.

O hub valida `meta` antes de despachar por REST, `agents:command` ou relay.
Após remover espaços nas extremidades, `traceparent` segue o formato hexadecimal
2-32-16-2 do agente e `tracestate` admite até 512 caracteres, 32 membros e
256 caracteres ASCII imprimíveis por valor. Os campos opcionais `request_id`,
`agent_id` e `trace_id` não podem conter apenas espaços. O hub preserva o contexto
válido e define os próprios identificadores e `timestamp`.

---

## Metodos suportados

### `agent.action.listAvailable`

Consulte o catálogo antes de escolher uma ação. Além dos requisitos de
[I/O fiel](#fluxo-rest-completo-de-io-fiel), hub e agente precisam anunciar
`extensions.agentActions.catalogVersion: 1`. Sem o anúncio, a ponte recusa
o encaminhamento com motivo `not_advertised`.

Em `command.params`, `page_size` aceita de 1 a 50 itens. Omita `cursor` na
primeira página. Para avançar, envie o `next_cursor` da resposta como
`cursor` até receber `null`. Cada item de `actions` identifica a ação,
seus gatilhos e a elegibilidade para I/O (`io_eligible`). A execução ainda
depende das permissões e da aprovação no agente. Consulte a
[especificação de I/O](../plug_agente/remote_action_io_specification.md).

### Consultas protegidas

Desde o contrato REST 2.5.0, a bridge, `agents:command` e o relay permitem
`sql.describeQuery` e `sql.execute` com `options.read_only: true`. O hub
confere, respectivamente, `sqlDescribeQuery: 1` e `sqlReadOnly: 1` na sessão
autenticada e pronta antes do envio. No [agente 58dffeb1](https://github.com/cesar-carlos/plug_agente/blob/58dffeb19d1d0ea81233b9d2d8d6f8dc9ce787a8/docs/communication/socket_communication_standard.md#guarded-select-v1),
a ativação é por banco. Reconecte o agente após a configuração para renovar a
negociação. O anúncio agrega funções habilitadas. O agente volta a verificar
o banco escolhido e as permissões ao receber o pedido.
Use a réplica da conexão do agente. Uma réplica antiga pode desconhecer a
proteção, por isso o hub recusa encaminhar esses pedidos por Redis.

| Banco        | Descrição de consulta                                         | Leitura protegida no agente                                                                                      |
| ------------ | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| SQL Anywhere | `sa_describe_query` e marcador de fonte provisionado pelo DBA | Conta de leitura dedicada, marcador e verificação da tabela. Homologação de Datasets com o driver real pendente. |
| SQL Server   | `sys.dm_exec_describe_first_result_set`                       | Conta de leitura dedicada e verificação dos privilégios efetivos sobre o banco e a tabela.                       |
| PostgreSQL   | Metadados da instrução preparada via ODBC                     | Verificação de `transaction_read_only` antes e depois da leitura na mesma sessão e rollback.                     |

As opções antigas `ENABLE_SQL_DESCRIBE_QUERY` e `ENABLE_SQL_READ_ONLY`
inicializam, respectivamente, a descrição no SQL Server e a leitura no
PostgreSQL. As novas combinações começam desligadas. Para uma consulta
portável, use uma tabela física qualificada, projeção simples e comparações
com parâmetros nomeados ligadas por `AND`. SQL Anywhere e SQL Server recusam
views na leitura protegida. Verificar privilégios na tabela não equivale a
tornar toda a transação somente leitura. As capacidades não concedem acesso
nem certificam o driver.

Envie um comando individual, com `id` explícito não nulo, `database` e
`client_token` sem aliases. Não inclua `idempotency_key`. As mesmas verificações
de fonte e estrutura se aplicam quando houver `expectedSource` e
`expectedStructure`. A estrutura exige a fonte. Os limites do hub são 1 MiB
de SQL e 2 MiB de parâmetros nomeados em UTF-8, sujeitos ao limite HTTP total.
Os exemplos mostram apenas o objeto `command`, com valores fictícios.

```json
{
  "jsonrpc": "2.0",
  "id": "estrutura-1",
  "method": "sql.describeQuery",
  "params": {
    "contractVersion": 1,
    "database": "exemplo",
    "client_token": "<token>",
    "sql": "SELECT id, saldo FROM dbo.contas"
  }
}
```

Para descrever uma consulta com filtros, confirme também a negociação de
`sqlDescribeQueryParams: 1`. Por exemplo, para `WHERE empresa = :empresa`,
inclua `"params": {"empresa": 1}` dentro de `command.params`. O agente
valida as referências e descreve a projeção sem executar a consulta.
Agentes anteriores podem recusar parâmetros. Não há `options`, linhas ou
stream. O objeto `result` contém `contractVersion: 1` e `column_metadata`
com 1 a 1024 colunas em ordem. Cada coluna tem `name` e `ordinal` iniciado em 1.
O tipo ODBC, quando enviado na descrição, exige o par `odbc_type` e
`type_system` (`odbc` ou `odbc_fast`). O agente pode incluir `native_type`,
`nullable`, `size`, `precision` e `scale`. No SQL Server, `size` corresponde
ao comprimento máximo em bytes. Comprimento ilimitado e nulabilidade incerta
são omitidos. Ausência não equivale a zero ou falso. No `sql.execute` legado,
continue aceitando colunas com apenas `name` e preserve campos adicionais.

```json
{
  "jsonrpc": "2.0",
  "id": "leitura-1",
  "method": "sql.execute",
  "params": {
    "database": "exemplo",
    "client_token": "<token>",
    "sql": "SELECT id FROM public.contas ORDER BY id",
    "options": { "read_only": true, "max_rows": 100 }
  }
}
```

Na leitura protegida, o agente devolve um resultado materializado com
`truncated` booleano e `row_count` igual ao tamanho de `rows`. Não habilite
`multi_result` ou `prefer_db_streaming`. Para a execução convencional, omita
`read_only`. O valor `false` é inválido.

Para paginar no SQL Anywhere ou SQL Server, negocie também
`sqlGuardedPagination: 1` e ordene por uma única chave projetada, única e
não nula. A bridge mantém a paginação anterior do PostgreSQL.
[Datasets](../integrations/datasets.md#limite-de-linhas-por-página) exige a
extensão de paginação e `sourceIdentity: 1` em todos os bancos. Nesse módulo
o hub define `options.max_rows` pelo tamanho da página, inclusive com cursor.
Na bridge genérica o campo continua opcional.

Se faltar a capacidade básica do método, o hub responde `CAPABILITY_UNAVAILABLE` antes do despacho
(HTTP 409 no REST). Verifique também o erro JSON-RPC dentro de uma resposta
HTTP 200. O relay não reutiliza respostas em cache para esses pedidos.
Não reenvie por falta de ACK, não repita sem a proteção e não substitua
a descrição pela execução de uma consulta.

### `sql.execute`

Executa um comando SQL no agente.

Para exigir somente leitura, siga o [contrato de consultas protegidas](#consultas-protegidas).

#### `command.params`

| Campo          | Tipo   | Obrigatorio | Descricao                                                 |
| -------------- | ------ | ----------- | --------------------------------------------------------- |
| `sql`          | string | sim         | Comando SQL (SELECT, INSERT, UPDATE, DELETE, MERGE, WITH) |
| `database`     | string | condicional | Obrigatório com `options.read_only: true`                 |
| `params`       | object | nao         | Parametros nomeados para o SQL (ex: `{ "id": 1 }`)        |
| `client_token` | string | condicional | Token opaco ou JWT para autorizacao no agente             |
| `clientToken`  | string | condicional | Alias de `client_token`                                   |
| `auth`         | string | condicional | Alias de `client_token`                                   |
| `options`      | object | nao         | Opcoes de execucao (ver tabela abaixo)                    |

Token de autorizacao: pelo menos um entre `client_token`, `clientToken` ou
`auth` e obrigatorio quando `enableClientTokenAuthorization` estiver ativo no agente.

#### Limites de tamanho (JSON logico, UTF-8)

Validacao no hub antes do `PayloadFrame` (constantes em `agent_command.ts`):

| Campo                                                                                           | Teto             |
| ----------------------------------------------------------------------------------------------- | ---------------- |
| `sql` (`sql.execute` e cada item de `sql.executeBatch`)                                         | **1 MiB** UTF-8  |
| `params` nomeado (objeto serializado em JSON)                                                   | **2 MiB** UTF-8  |
| `agent.getHealth` / `agent.getProfile` / `client_token.getPolicy` `params` (objeto serializado) | **64 KiB** UTF-8 |
| `rpc.discover` `params` (objeto serializado)                                                    | **64 KiB** UTF-8 |

O limite HTTP total continua a ser `REQUEST_BODY_LIMIT`; estes tetos evitam cargas JSON enormes mesmo com body permitido maior.

#### `command.params.options`

| Campo                 | Tipo    | Obrigatorio | Restricoes                         | Descricao                                                                                                                                                                                                                                                                                                                                            |
| --------------------- | ------- | ----------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timeout_ms`          | integer | nao         | 1..300000 (5 min)                  | Timeout de execucao SQL no agente (ms)                                                                                                                                                                                                                                                                                                               |
| `max_rows`            | integer | nao         | 1..1000000                         | Maximo de linhas retornadas; o limite efetivo pode ser reduzido pelo acordo hub/agente nas capabilities                                                                                                                                                                                                                                              |
| `page`                | integer | nao         | >= 1, requer `page_size`           | Numero da pagina (1-based)                                                                                                                                                                                                                                                                                                                           |
| `page_size`           | integer | nao         | 1..50000, requer `page`            | Linhas por pagina                                                                                                                                                                                                                                                                                                                                    |
| `cursor`              | string  | nao         | exclusivo com `page`/`page_size`   | Token opaco de continuacao (keyset)                                                                                                                                                                                                                                                                                                                  |
| `execution_mode`      | string  | nao         | `managed` \| `preserve`            | Modo de tratamento da SQL. `managed` (default) permite reescrita gerenciada para paginacao. `preserve` executa a SQL exatamente como enviada, sem reescrita. Nao pode ser combinado com `page`, `page_size` ou `cursor`                                                                                                                              |
| `preserve_sql`        | boolean | nao         | exclusivo com paginacao            | Alias legado para `execution_mode: "preserve"`. Nao pode ser combinado com `page`, `page_size` ou `cursor`                                                                                                                                                                                                                                           |
| `multi_result`        | boolean | nao         | exclusivo com paginacao e `params` | Habilita retorno de multiplos result sets                                                                                                                                                                                                                                                                                                            |
| `prefer_db_streaming` | boolean | nao         | preferencia apenas                 | Preferencia para streaming direto do banco em `SELECT` elegivel; o hub valida e repassa, e a decisao final fica no runtime do agente. Sem este flag, um `SELECT` sem paginacao, cursor nem `multi_result` ainda pode ser promovido a chunks quando as linhas materializadas passam do menor entre 512 KiB e um quarto de `max_decoded_payload_bytes` |
| `read_only`           | boolean | não         | somente `true`, pedido individual  | Exige `sqlReadOnly: 1` e resultado materializado. Ver [consultas protegidas](#consultas-protegidas).                                                                                                                                                                                                                                                 |

Regras de combinacao:

- `page` e `page_size` devem ser enviados juntos.
- `cursor` nao pode ser combinado com `page`/`page_size`.
- `execution_mode: "preserve"` e `preserve_sql: true` nao podem ser combinados com `page`, `page_size` ou `cursor`.
- `multi_result: true` nao pode ser combinado com paginacao nem `params`.
- **Paginacao e `ORDER BY` (contrato plug_agente v2.4+):** com `page`+`page_size` ou com `cursor`, a SQL deve declarar **`ORDER BY` explicito**. Sem ordenacao estavel, paginacao offset/keyset pode ser inconsistente ou o agente pode rejeitar/validar a consulta. Para `cursor` keyset, use ordenacao deterministica (ex.: chave unica ou desempate por coluna unica).

#### Campos opcionais validados e encaminhados ao agente

| Campo             | Tipo   | Obrigatorio | Descricao                                                  |
| ----------------- | ------ | ----------- | ---------------------------------------------------------- |
| `idempotency_key` | string | nao         | Chave de deduplicacao (TTL 5min quando feature flag ativo) |
| `database`        | string | nao         | Override de database/DSN alvo                              |

Esses campos sao validados no bridge REST e encaminhados ao agente.

---

### `sql.executeBatch`

Executa multiplos comandos SQL em sequencia.

#### `command.params`

| Campo          | Tipo   | Obrigatorio | Descricao                                            |
| -------------- | ------ | ----------- | ---------------------------------------------------- |
| `commands`     | array  | sim         | Array de comandos SQL (min 1 item)                   |
| `client_token` | string | condicional | Token opaco ou JWT (ou alias `clientToken` / `auth`) |
| `clientToken`  | string | condicional | Alias de `client_token`                              |
| `auth`         | string | condicional | Alias de `client_token`                              |
| `options`      | object | nao         | Opcoes de execucao (ver abaixo)                      |

#### `command.params.commands[]`

| Campo             | Tipo    | Obrigatorio | Descricao                                                                                                              |
| ----------------- | ------- | ----------- | ---------------------------------------------------------------------------------------------------------------------- |
| `sql`             | string  | sim         | Comando SQL                                                                                                            |
| `params`          | object  | nao         | Parametros nomeados para o comando SQL                                                                                 |
| `execution_order` | integer | nao         | Ordem explicita de execucao (>= 0). Itens com `execution_order` executam antes dos itens sem ordem, em ordem crescente |

#### `command.params.options`

| Campo                                | Tipo    | Obrigatorio | Descricao                                                                                      |
| ------------------------------------ | ------- | ----------- | ---------------------------------------------------------------------------------------------- |
| `timeout_ms`                         | integer | nao         | Timeout de execucao total do batch (ms)                                                        |
| `max_rows`                           | integer | nao         | Maximo de linhas por comando                                                                   |
| `transaction`                        | boolean | nao         | Envolve os comandos em uma transacao unica                                                     |
| `max_parallel_read_only_batch_items` | integer | nao         | Opt-in de paralelismo para SELECTs read-only; o agente aplica safety cap conforme pool interno |

#### Campos opcionais validados e encaminhados ao agente

| Campo             | Tipo   | Obrigatorio | Descricao                     |
| ----------------- | ------ | ----------- | ----------------------------- |
| `idempotency_key` | string | nao         | Chave de deduplicacao         |
| `database`        | string | nao         | Override de database/DSN alvo |

---

### `sql.bulkInsert`

Insert nativo ODBC para cargas grandes. O hub valida tetos de linhas
(`AGENT_SQL_BULK_INSERT_MAX_ROWS`) e de JSON UTF-8
(`AGENT_SQL_BULK_INSERT_MAX_JSON_BYTES`) antes do `PayloadFrame`.

No agente, o caminho chunked `executeDirect` e atomico (begin/commit).
Parallel/BCP nao entra quando a atomicidade e exigida. Falha nesse caminho
pode deixar escrita parcial: inspecione a tabela antes de retentar. O hub
nao reescreve o lote nem deduz atomicidade.

---

### `sql.cancel`

Cancela trabalho SQL rastreado ainda ativo: streaming, execucao materializada,
batch e trabalho enfileirado. Disponivel quando `enableSocketCancelMethod`
esta ativo no agente. IDs desconhecidos continuam `-32109` /
`execution_not_found`.

#### `command.params`

| Campo          | Tipo   | Obrigatorio | Descricao                                                                                           |
| -------------- | ------ | ----------- | --------------------------------------------------------------------------------------------------- |
| `execution_id` | string | condicional | ID da execucao a cancelar (pelo menos um de `execution_id` ou `request_id`)                         |
| `request_id`   | string | condicional | ID do request a cancelar (pelo menos um de `execution_id` ou `request_id`)                          |
| `client_token` | string | condicional | Mesma credencial que iniciou a request quando `enableClientTokenAuthorization` esta ativo no agente |
| `clientToken`  | string | condicional | Alias de `client_token`                                                                             |
| `auth`         | string | condicional | Alias de `client_token`                                                                             |

O hub valida e encaminha o token. O agente associa a execucao ao hash SHA-256
da credencial e nao guarda o segredo. Token divergente volta `-32002` /
`unauthorized` com `error.data.subreason` `cancel_token_mismatch`. Com
autorizacao por token ativa, execucao sem proprietario verificavel tambem nao
cancela via RPC. O cancelamento interno por disconnect do socket continua
best-effort no agente e nao passa por este gate.

Um request pode ter varios handles ODBC (batch read-only paralelo). O
cancelamento tenta todos os handles da request. Timeout, cancelamento ou
handle incerto podem colocar o pool nativo do agente em quarentena; isso e
interno do runtime e nao muda o envelope do hub.

---

### `agent.action.*`

REST/`agents:command` e relay nao reenviam automaticamente `run`/`cancel`
por perda de ACK, mesmo com chave de idempotencia. Timeout ou desconexao apos
dispatch pode deixar o resultado incerto: `ACTION_OUTCOME_UNKNOWN`,
`retryable:false`, `outcome_unknown:true`, `recovery:reconcile_execution`.
Consulte `getExecution` se possuir `execution_id`; caso contrario reconcilie
com o historico do agente. Nao presuma ausencia de efeitos nem reenvie
automaticamente. Recusas anteriores ao dispatch preservam o erro original.

A tabela abaixo cobre as ações básicas em REST, `agents:command` e relay.
O hub valida e encaminha o pedido. A configuração `enableRemoteAgentActions`
e a decisão de executar ficam no agente. Para as extensões, consulte o
[catálogo](#agentactionlistavailable) e o [fluxo de I/O](#fluxo-rest-completo-de-io-fiel).

`capabilities.extensions.agentActions.supportedTypes` e uma fotografia dos
adapters elegiveis para remoto (tipicamente `executable`, `script`, `jar`) e
pode variar por instalacao. `commandLine` e somente local/manual e nao e
anunciado como tipo remoto. `agent.action.validateRun` e a fonte de verdade
para saber se uma acao concreta pode ser iniciada.

| Metodo                      | Side effect | Params obrigatorios            | Notas                                                                                                                                                                                         |
| --------------------------- | ----------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent.action.run`          | sim         | `action_id`, `idempotency_key` | `trigger_id` opcional. Exige gatilho `remote` habilitado; no codigo revisado, o rate limit antecede a resolucao do gatilho. A resposta identifica a execucao, nao sua conclusao               |
| `agent.action.validateRun`  | nao         | `action_id`, `idempotency_key` | Preflight sem persistir execucao nem iniciar processo. O hub aceita `trigger_id` opcional; suporte do agente em alinhamento coordenado                                                        |
| `agent.action.cancel`       | sim         | `execution_id`                 | No Windows, processo associado a Job Object e encerrado como arvore. Rate limit e auditoria usam `action_id` da execucao, nao `execution_id`                                                  |
| `agent.action.getExecution` | nao         | `execution_id`                 | Leitura redigida. Paginacao UTF-8 de stdout/stderr via `stdout_offset`, `stderr_offset` e `max_output_bytes` (defeito 65536, teto 524288 por stream). Prefetch nao hidrata o output capturado |

Aliases `client_token` / `clientToken` / `auth` seguem a mesma regra dos
metodos SQL quando `enableClientTokenAuthorization` esta ativo. Ausencia do
token: `-32001` / `missing_client_token`. Feature desligada: `-32002` /
`agent_actions_remote_disabled`. Rate limit: `-32013` /
`agent_action_remote_rate_limited` com `retry_after_ms` (o hub propaga
`Retry-After`). Detalhe normativo:
`plug_agente/docs/communication/socket_agent_actions.md`.

**Legacy versus negotiated I/O:** arbitrary `runtimeParameters`, inline business
context and remote commands remain rejected. Legacy getExecution output is text,
not a faithful byte representation. With exact `agentActions.io` v1 and explicit
homologation opt-in, the bridge also accepts the generic byte I/O methods.
run and validateRun both accept optional trigger_id and negotiated io configuration.
Use the [integration reference](../plug_agente/remote_action_io_specification.md)
and [examples](../plug_agente/remote_action_io_examples.md) to distinguish legacy
fields, runtime extensions and draft examples. Neither route availability nor
these documents enable production. Unknown mutations must be reconciled, not retried.

---

### `client_token.getPolicy`

Introspecao da **politica de autorizacao** ja resolvida para o token apresentado
(mesmo pipeline que `sql.execute` no agente), **sem executar SQL**. O resultado
inclui identificadores, flags (`all_tables`, `all_views`,
`global_permissions`, `all_permissions` legado derivado), regras por recurso,
estado de revogacao e `payload` com metadados (valores sensiveis podem ser
redigidos no agente). `all_permissions` e o acesso SQL global derivado, nao um
bypass: `payload.database` continua exigindo o database correspondente, SQL
sem recurso classificavel continua bloqueado, e `agent.action.*` exige os
proprios escopos e allowlist.

Mudanca efetiva de permissao SQL, `payload.database`, escopo de
`agent.action.*` ou allowlist de `action_ids` rotaciona o token opaco no
agente. O valor anterior deixa de autorizar. Campos de payload sem efeito
autorizativo nao rotacionam a credencial.

No transporte do agente, so `token_revoked` pede refresh da credencial do hub,
uma vez por sessao. `authentication_failed` de client token e registado e nao
renova o JWT do hub.

Requer plug*agente com o metodo implementado (introduzido no perfil **2.7**). Com auth desativada no agente ou introspecao desativada
(`enableClientTokenPolicyIntrospection`), o agente pode responder com erro
`-32602` e `reason` especifico; rate limit do agente pode devolver `-32013`
(`client_token_get_policy_rate_limited`) com `error.data.retry_after_ms` e
`reset_at` — o hub propaga automaticamente esses hints para o header HTTP
`Retry-After` (ver secao *`Retry-After` derivado de erros RPC\_ acima). Ver
`plug_agente/docs/communication/socket_communication_standard.md` e os JSON
Schemas `rpc.params.client-token-get-policy.schema.json` /
`rpc.result.client-token-get-policy.schema.json`.

#### `command.params`

| Campo          | Tipo   | Obrigatorio | Descricao                                            |
| -------------- | ------ | ----------- | ---------------------------------------------------- |
| `client_token` | string | condicional | Token opaco ou JWT (ou alias `clientToken` / `auth`) |

Obrigatorio quando `enableClientTokenAuthorization` estiver ativo no agente (mesma regra que `sql.execute`).

---

### `rpc.discover`

Retorna o documento OpenRPC do agente com o catalogo de metodos suportados.

#### `command.params`

| Campo | Tipo   | Obrigatorio | Descricao                    |
| ----- | ------ | ----------- | ---------------------------- |
| (any) | object | nao         | Parametros livres (opcional) |

Nao requer token de autorizacao.

---

## Batch JSON-RPC nativo (array em `command`)

Alem do metodo `sql.executeBatch` (batch semantico do agente), a rota tambem
aceita **batch JSON-RPC nativo** no campo `command` (array de requests).

Em um array que contém `sql.execute` com `expectedSource`, o Hub exige
`batchSupport: true` e `sourceIdentity: 1` na sessão autenticada do agente.
Para `expectedStructure` também exige `sourceSchema: 1` e, para constraints,
`sourceConstraints: 1`. A ausência de um requisito impede o envio do envelope
inteiro com `CAPABILITY_UNAVAILABLE`. Consultas com identidade verificada,
isoladas ou em array, não são reenviadas após perda de ACK.
Cada item deve apresentar a credencial,
o banco e a identidade correspondentes. O perfil de consultas publicadas do
MCP usa exclusivamente leituras autorizadas e IDs distintos. A resposta em
`response.items` é correlacionada por ID. Os SELECTs podem executar em paralelo
e não constituem snapshot simultâneo. A camada de transporte não interpreta
o SQL nem concede autorização. O Hub mantém os limites negociados do agente.

Os métodos semânticos `sql.executeBatch` e `sql.bulkInsert` não aceitam essas
provas de identidade. A opção de transação e a chave de idempotência não garantem
um comprovante durável. Não converter um pedido desses métodos em chamadas
separadas nem reenviar diante de resultado incerto.

Regras:

- min 1 item, max 32 itens.
- IDs devem ser unicos entre itens que ja tem `id` definido (string/number); itens com `id: null`
  sao notifications e ficam de fora dessa checagem.
- Itens **sem** a propriedade `id` recebem UUID gerado pelo servidor (como comando unico) e passam
  a aguardar resposta para esse `id`.
- Itens com **`id: null`** sao notifications e nao entram na lista de correlacao; a resposta
  normalizada do batch so inclui itens para os quais houve `rpc:response` com `id` nao-nulo.
- Batch com pelo menos um item que nao e notification (omitido `id` ou `id` nao-nulo) retorna HTTP 200
  com `response.type = "batch"` quando todas as respostas esperadas chegam.
- Batch somente com notifications (`id: null` em todos os itens) retorna HTTP 202.

**Canal Socket (`agents:command` no `/consumers`):** as mesmas regras de correlacao e de notifications aplicam-se ao comando validado; em vez de HTTP 202, o hub responde com `agents:command_response` em que `response.type === "notification"`, `accepted: true` e `acceptedCommands` igual ao numero de comandos aceites (fire-and-forget). Batch misto (`id: null` + itens com `id`) continua a aguardar `rpc:response` so para os ids correlacionados; o corpo normalizado `response.type === "batch"` pode ter **menos** itens do que o pedido (so entram respostas com `id` nao-nulo no payload do agente).

### Limite de um `agentId` por envelope (REST e Socket)

Tanto a rota REST quanto o evento Socket `agents:command` aceitam **exatamente
um** `agentId` por envelope. Quando `command` e um array (batch JSON-RPC
nativo), **todos os itens sao despachados para o mesmo agente** declarado no
`agentId` do envelope.

Consequencias praticas para fan-out cross-agent:

- Um `mergeAll` que precisa consultar N agentes diferentes **deve emitir N
  envelopes** (REST: N POSTs; Socket: N `agents:command` events), um para
  cada `agentId`.
- Empacotar requests de varios agentes num unico `agents:command` com array
  de comandos resulta em **todos** os comandos sendo enviados ao mesmo
  agente declarado no envelope. Comandos cujo `id` o agente alvo nao
  reconhece nao retornarao `rpc:response`, e o cliente vera o request
  "preso" ate o timeout (15s por padrao). **Isto e um erro de uso, nao um
  defeito do hub.**
- O batch nativo so faz sentido quando todos os itens compartilham o mesmo
  agente alvo (ex.: rodar 32 selects no mesmo agente numa unica viagem).
- Clientes que coordenam batches via componente como
  `AgentCommandBatchCoordinator` devem **agrupar por `agentId` antes** de
  empacotar — nunca colocar comandos de agentes diferentes no mesmo
  envelope.

Para fan-out cross-agent eficiente, recomenda-se o canal **relay**
(`relay:rpc.request`) que ja associa conversa ao `agentId` no
`relay:conversation.start` e mantem correlacao por `conversationId`. Batch no
relay: `relay:rpc.request.batch` — **shipped**, gated por
`SOCKET_RELAY_BATCH_ENABLED` (default `false`). Ver
[ADR 0008](../adrs/0008-relay-batch-protocol.md) e
[`socket_relay_protocol.md`](../socket/socket_relay_protocol.md).

### Exemplo de batch JSON-RPC misto

```json
{
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "command": [
    {
      "jsonrpc": "2.0",
      "method": "sql.execute",
      "id": "q1",
      "params": {
        "sql": "SELECT 1",
        "client_token": "a1b2c3d4e5f6"
      }
    },
    {
      "jsonrpc": "2.0",
      "method": "sql.execute",
      "id": null,
      "params": {
        "sql": "INSERT INTO logs (msg) VALUES ('ok')",
        "client_token": "a1b2c3d4e5f6"
      }
    },
    {
      "jsonrpc": "2.0",
      "method": "sql.execute",
      "id": "q2",
      "params": {
        "sql": "SELECT 2",
        "client_token": "a1b2c3d4e5f6"
      }
    }
  ]
}
```

---

## Server-side phase diagnostics (`requestServerTimings`)

Aplicavel a **REST** (`POST /api/v1/agents/commands`) e ao **Socket
`agents:command` no `/consumers`**. Quando o cliente envia
`requestServerTimings: true`, o hub anexa um snapshot de fases ao envelope de
resposta (`agents:command_response` no Socket; campo top-level `serverTimings`
no REST):

```json
{
  "success": true,
  "requestId": "...",
  "response": {/* corpo JSON-RPC normalizado */},
  "serverTimings": {
    "schemaVersion": 1,
    "phasesMs": {
      "transform_ms": 0.42,
      "queue_wait_ms": 0.01,
      "dispatch_preflight_ms": 0.18,
      "encode_ms": 0.86,
      "emit_to_socket_ms": 0.06,
      "agent_to_hub_ms": 142.2,
      "inbound_decode_ms": 0.41,
      "pending_resolve_ms": 0.18,
      "normalize_ms": 0.05,
      "response_write_ms": 0.04
    }
  }
}
```

Em erro, `serverTimings` aparece como **sibling** do campo `error` na mesma
posicao do envelope (`{ success: false, requestId?, error, serverTimings? }`).

Regras do contrato:

- Todos os valores em **milissegundos**, arredondados a 3 casas decimais.
- `schemaVersion` espelha `BRIDGE_LATENCY_PHASES_SCHEMA_VERSION` no hub
  (atualmente `1`). Consumers **devem** tolerar chaves desconhecidas em
  `phasesMs` — novas fases podem ser adicionadas em versoes minor.
- Custo por resposta: ~120 bytes. O opt-in evita inflar fan-out de alto
  throughput que nao consome timings.
- Forca a criacao da sessao de trace mesmo com
  `BRIDGE_LATENCY_TRACE_ENABLED=false`. A persistencia em DB continua
  respeitando a amostragem global (`BRIDGE_LATENCY_TRACE_SAMPLE_PERCENT`).
- **Seguranca:** apenas valores de tempo sao expostos. `trace_id`,
  `agentSocketId`, identificadores de fila e qualquer outro campo de
  topologia operacional nao aparecem no envelope.
- REST e Socket `agents:command` usam a mesma forma de envelope
  (campo top-level `serverTimings`).

Para o canal **relay** (`relay:rpc.request` no `/consumers`), o opt-in
equivalente vive no envelope do request e injeta `meta.serverTimings` no
JSON-RPC da resposta. Ver
[`docs/socket/socket_relay_protocol.md`](../socket/socket_relay_protocol.md) ("Server-side
phase diagnostics").

---

## `pagination` (nivel do body, nao do command)

Quando informado, o servidor injeta os valores em `command.params.options`
antes de enviar ao agente. Isso simplifica o uso pelo cliente HTTP.

**Precedencia:** Quando `body.pagination` e `command.params.options` definem
paginacao (page/page_size ou cursor), os valores de `body.pagination` tem
precedencia e sobrescrevem os de `command.params.options`.

| Campo      | Tipo    | Obrigatorio | Restricoes                      | Descricao                   |
| ---------- | ------- | ----------- | ------------------------------- | --------------------------- |
| `page`     | integer | condicional | >= 1, requer `pageSize`         | Numero da pagina (1-based)  |
| `pageSize` | integer | condicional | 1..50000, requer `page`         | Linhas por pagina           |
| `cursor`   | string  | condicional | exclusivo com `page`/`pageSize` | Token de continuacao keyset |

Conversao automatica: `pageSize` (camelCase HTTP) -> `page_size` (snake_case
agente).

Regras:

- `page` e `pageSize` devem ser enviados juntos.
- `cursor` nao pode ser combinado com `page`/`pageSize`.
- Quando `pagination` e informado, pelo menos uma das opcoes e obrigatoria.
- A SQL do `sql.execute` deve incluir **`ORDER BY` explicito** quando houver paginacao (mesma regra que `command.params.options`; ver secao acima).

---

## Exemplos de request

### sql.execute simples

```json
{
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "command": {
    "jsonrpc": "2.0",
    "method": "sql.execute",
    "id": "req-001",
    "params": {
      "sql": "SELECT * FROM users WHERE id = :id",
      "params": { "id": 1 },
      "client_token": "a1b2c3d4e5f6"
    }
  }
}
```

### sql.execute com `payloadFrameCompression` (frame hub → agente)

O campo opcional afeta apenas o `PayloadFrame` que o hub emite em `rpc:request` no `/agents` (nao o corpo HTTP em si). Mesmos valores que no relay: `default` (auto + limiar 4096 + guarda de inflacao), `none`, `always` (preferencia por gzip, ainda limitada pela guarda de inflacao).

```json
{
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "payloadFrameCompression": "always",
  "command": {
    "jsonrpc": "2.0",
    "method": "sql.execute",
    "id": "req-compress-001",
    "params": {
      "sql": "SELECT 1",
      "client_token": "a1b2c3d4e5f6"
    }
  }
}
```

### sql.execute com `api_version` e `meta`

Opcionalmente, `meta.outbound_compression` (`none`, `gzip` ou `auto`) segue o contrato do
plug_agente: pedido ao agente para a politica de compressao do `PayloadFrame` em respostas
(`rpc:response` e eventos de stream com o mesmo `id`). Continua a valer negociacao no handshake
e limiares; notificacoes sem `id` utilizavel ignoram o hint.

```json
{
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "command": {
    "jsonrpc": "2.0",
    "method": "sql.execute",
    "id": "req-meta-001",
    "api_version": "2.5",
    "meta": {
      "traceparent": "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00",
      "tracestate": "vendor=value",
      "outbound_compression": "auto"
    },
    "params": {
      "sql": "SELECT 1",
      "client_token": "a1b2c3d4e5f6"
    }
  }
}
```

### sql.execute com execution_mode preserve (passthrough)

```json
{
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "command": {
    "jsonrpc": "2.0",
    "method": "sql.execute",
    "id": "req-preserve-001",
    "params": {
      "sql": "SELECT * FROM users LIMIT 10",
      "client_token": "a1b2c3d4e5f6",
      "options": {
        "execution_mode": "preserve"
      }
    }
  }
}
```

### sql.execute com paginacao via body.pagination

```json
{
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "timeoutMs": 20000,
  "pagination": {
    "page": 1,
    "pageSize": 100
  },
  "command": {
    "jsonrpc": "2.0",
    "method": "sql.execute",
    "id": "req-002",
    "params": {
      "sql": "SELECT * FROM users ORDER BY id",
      "client_token": "a1b2c3d4e5f6"
    }
  }
}
```

### sql.execute com cursor

```json
{
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "pagination": {
    "cursor": "eyJ2IjoyLCJwYWdlIjoyfQ"
  },
  "command": {
    "jsonrpc": "2.0",
    "method": "sql.execute",
    "id": "req-003",
    "params": {
      "sql": "SELECT * FROM users ORDER BY id",
      "client_token": "a1b2c3d4e5f6"
    }
  }
}
```

### sql.execute com multi_result

```json
{
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "command": {
    "jsonrpc": "2.0",
    "method": "sql.execute",
    "id": "req-004",
    "params": {
      "sql": "SELECT * FROM users; SELECT COUNT(*) FROM orders",
      "client_token": "a1b2c3d4e5f6",
      "options": {
        "multi_result": true
      }
    }
  }
}
```

### sql.execute com idempotency_key

`idempotency_key` nao substitui `command.id`: o `command.id` continua sendo a
correlacao JSON-RPC e tambem participa do guard de replay do bridge. Use
`idempotency_key` para deduplicacao de negocio/execucao no agente quando a mesma
operacao puder ser reentregue com um novo `command.id`.

```json
{
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "command": {
    "jsonrpc": "2.0",
    "method": "sql.execute",
    "id": "req-005",
    "params": {
      "sql": "INSERT INTO logs (msg) VALUES ('test')",
      "client_token": "a1b2c3d4e5f6",
      "idempotency_key": "idem-abc-123"
    }
  }
}
```

### sql.execute com UPDATE

```json
{
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "command": {
    "jsonrpc": "2.0",
    "method": "sql.execute",
    "id": "req-006",
    "params": {
      "sql": "UPDATE users SET status = :status, updated_at = CURRENT_TIMESTAMP WHERE id = :id",
      "params": {
        "id": 42,
        "status": "inactive"
      },
      "client_token": "a1b2c3d4e5f6"
    }
  }
}
```

### sql.execute com DELETE

```json
{
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "command": {
    "jsonrpc": "2.0",
    "method": "sql.execute",
    "id": "req-007",
    "params": {
      "sql": "DELETE FROM sessions WHERE expires_at < :cutoff",
      "params": {
        "cutoff": "2026-03-01T00:00:00Z"
      },
      "client_token": "a1b2c3d4e5f6"
    }
  }
}
```

### sql.executeBatch

```json
{
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "command": {
    "jsonrpc": "2.0",
    "method": "sql.executeBatch",
    "id": "batch-001",
    "params": {
      "commands": [
        { "sql": "SELECT * FROM users", "execution_order": 0 },
        { "sql": "SELECT COUNT(*) AS total FROM orders" }
      ],
      "client_token": "a1b2c3d4e5f6",
      "options": {
        "transaction": true,
        "timeout_ms": 30000
      }
    }
  }
}
```

### sql.executeBatch com SELECT, INSERT, UPDATE e DELETE

```json
{
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "command": {
    "jsonrpc": "2.0",
    "method": "sql.executeBatch",
    "id": "batch-002",
    "params": {
      "commands": [
        {
          "sql": "SELECT id, status FROM users WHERE id = :id",
          "params": { "id": 42 },
          "execution_order": 0
        },
        {
          "sql": "INSERT INTO audit_logs (entity, entity_id, action) VALUES ('user', :id, 'status_change')",
          "params": { "id": 42 },
          "execution_order": 1
        },
        {
          "sql": "UPDATE users SET status = :status WHERE id = :id",
          "params": { "id": 42, "status": "inactive" },
          "execution_order": 2
        },
        {
          "sql": "DELETE FROM user_sessions WHERE user_id = :id",
          "params": { "id": 42 },
          "execution_order": 3
        }
      ],
      "client_token": "a1b2c3d4e5f6",
      "options": {
        "transaction": true,
        "timeout_ms": 30000
      }
    }
  }
}
```

### sql.cancel

```json
{
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "command": {
    "jsonrpc": "2.0",
    "method": "sql.cancel",
    "id": "cancel-001",
    "params": {
      "execution_id": "exec-456",
      "client_token": "a1b2c3d4e5f6"
    }
  }
}
```

### rpc.discover

```json
{
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "command": {
    "jsonrpc": "2.0",
    "method": "rpc.discover",
    "id": "discover-001"
  }
}
```

---

## Response HTTP

### Sucesso (200)

```json
{
  "mode": "bridge",
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "requestId": "req-001",
  "response": {
    "type": "single",
    "success": true,
    "item": {
      "id": "req-001",
      "success": true,
      "result": {
        "execution_id": "exec-789",
        "started_at": "2026-03-17T10:00:00Z",
        "finished_at": "2026-03-17T10:00:01Z",
        "rows": [{ "id": 1, "name": "Alice" }],
        "row_count": 1,
        "affected_rows": 0,
        "column_metadata": [
          { "name": "id", "type": "INTEGER" },
          { "name": "name", "type": "TEXT" }
        ]
      }
    }
  }
}
```

### Notification aceita (202)

Quando o payload e **somente notification** JSON-RPC: comando unico com `id: null`,
ou batch em que **cada** item tem `id: null`. (`id` omitido **nao** e notification
nesta API: o servidor gera UUID e aguarda resposta.) O bridge nao aguarda
`rpc:response` e retorna:

```json
{
  "mode": "bridge",
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "requestId": "95dd8edc-ceec-4541-b98d-fec17d61f32e",
  "notification": true,
  "acceptedCommands": 1
}
```

### Sucesso com paginacao

O agente retorna `result.pagination` quando a request inclui
`options.page` + `options.page_size` ou `options.cursor`:

```json
{
  "mode": "bridge",
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "requestId": "req-002",
  "response": {
    "type": "single",
    "success": true,
    "item": {
      "id": "req-002",
      "success": true,
      "result": {
        "execution_id": "exec-790",
        "started_at": "2026-03-17T10:00:00Z",
        "finished_at": "2026-03-17T10:00:01Z",
        "rows": [],
        "row_count": 0,
        "pagination": {
          "page": 1,
          "page_size": 100,
          "returned_rows": 0,
          "has_next_page": false,
          "has_previous_page": false,
          "current_cursor": "eyJ2IjoyLCJwYWdlIjoxfQ",
          "next_cursor": "eyJ2IjoyLCJwYWdlIjoyfQ"
        }
      }
    }
  }
}
```

### Sucesso com multi_result

```json
{
  "mode": "bridge",
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "requestId": "req-004",
  "response": {
    "type": "single",
    "success": true,
    "item": {
      "id": "req-004",
      "success": true,
      "result": {
        "execution_id": "exec-791",
        "started_at": "2026-03-17T10:00:00Z",
        "finished_at": "2026-03-17T10:00:01Z",
        "rows": [],
        "row_count": 0,
        "multi_result": true,
        "result_set_count": 2,
        "item_count": 2,
        "result_sets": [
          {
            "index": 0,
            "rows": [{ "id": 1, "name": "Alice" }],
            "row_count": 1,
            "column_metadata": [{ "name": "id" }, { "name": "name" }]
          },
          {
            "index": 1,
            "rows": [{ "orders_count": 5 }],
            "row_count": 1,
            "column_metadata": [{ "name": "orders_count" }]
          }
        ],
        "items": [
          {
            "type": "result_set",
            "index": 0,
            "result_set_index": 0,
            "rows": [{ "id": 1, "name": "Alice" }],
            "row_count": 1
          },
          {
            "type": "result_set",
            "index": 1,
            "result_set_index": 1,
            "rows": [{ "orders_count": 5 }],
            "row_count": 1
          }
        ]
      }
    }
  }
}
```

### Erro RPC do agente (200, erro no payload)

O HTTP retorna 200 porque o proxy funcionou. O erro e indicado dentro de
`response`:

```json
{
  "mode": "bridge",
  "agentId": "3183a9f2-429b-46d6-a339-3580e5e5cb31",
  "requestId": "req-001",
  "response": {
    "type": "single",
    "success": false,
    "item": {
      "id": "req-001",
      "success": false,
      "error": {
        "code": -32102,
        "message": "SQL execution failed",
        "data": {
          "reason": "sql_execution_failed",
          "category": "sql",
          "retryable": false,
          "user_message": "Nao foi possivel executar a consulta.",
          "technical_message": "Database driver returned an execution error.",
          "correlation_id": "corr-req-001",
          "timestamp": "2026-03-17T10:00:01Z"
        }
      }
    }
  }
}
```

### Erros HTTP (proxy)

Em REST e `agents:command_response`, um `503 SERVICE_UNAVAILABLE` com
`error.details.commandDispatched: true` e `error.details.outcomeUnknown: true`
indica que o comando pode ter produzido efeitos. Isso inclui desconexão ou
timeout após envio e perda de resposta após publicação confirmada para outra
réplica. O hub não marca como enviado um pedido expirado na fila. Hubs anteriores
podem omitir os campos mesmo após o envio. A ausência das flags ou de ACK não
autoriza repetir SQL. Reconcilie o resultado antes de decidir sobre outra execução.
Operações protegidas e ações mantêm seus códigos específicos.

| Status | Condição                                          | Como interpretar                                                                                                                                                              |
| ------ | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | Corpo inválido                                    | Falha de validação em `agentCommandBodySchema`.                                                                                                                               |
| 401    | Token ausente ou inválido                         | Falha de autenticação.                                                                                                                                                        |
| 403    | Agente inativo ou acesso negado                   | O hub verifica a autorização a cada comando.                                                                                                                                  |
| 404    | Cadastro inexistente                              | `AGENT_NOT_FOUND`. Um 404 vindo de outra réplica mantém seu significado original.                                                                                             |
| 200    | Erro JSON-RPC normalizado                         | Sem rota antes do envio, um agente ativo e autorizado retorna `response.success: false`, código `-32000`, mensagem `agent_offline` e motivo `agent_disconnected_at_dispatch`. |
| 503    | Sem resposta correlacionável ou indisponibilidade | Inclui notificações com todos os IDs nulos para agente offline, sobrecarga e desconexão enquanto o hub aguarda resposta.                                                      |

Antes, a ausência de registro local desde a inicialização podia gerar 404 mesmo
com cadastro ativo no PostgreSQL. Agora o REST e o Socket `agents:command` usam
o mesmo erro de agente offline também nesse caso. Confira `response.success`
e o erro de cada item, mesmo em HTTP 200 ou com sucesso no envelope do Socket.
O hub conserva os IDs informados, gera IDs omitidos e trata `id: null` como
notificação. Aguarde a presença voltar antes de iniciar novas consultas.
Em caso de interrupção após possível envio, reconcilie o resultado antes de
qualquer nova execução. Um ACK isolado não comprova conclusão.

Quando o `503` for causado por overload (fila cheia ou espera em fila expirada),
o servidor inclui:

- Header `Retry-After` (segundos)
- `details.retry_after_ms` no body (ambiente nao-producao)

### `Retry-After` derivado de erros RPC do agente (`-32013`)

Mesmo em respostas HTTP `200` (proxy bem-sucedido + erro JSON-RPC no payload),
o hub adiciona o header HTTP padrao `Retry-After` quando a resposta do agente
inclui `error.code: -32013` (`rate_limited`) com:

- `error.data.retry_after_ms` (milissegundos ate poder retentar), **ou**
- `error.data.reset_at` (ISO-8601 do fim da janela)

O valor e arredondado **para cima** em segundos (minimo `1`). Em batch
JSON-RPC com varios `-32013`, o hub usa o **maior** valor para nao sugerir
retry mais cedo do que o limite mais restrito.

Esse caminho e especialmente util para o metodo `client_token.getPolicy`
(introduzido no perfil 2.7 do `plug_agente`), que tem rate limit dedicado por `agent_id` + hash do
credential. O cliente HTTP pode usar diretamente `Retry-After` para backoff
sem precisar parsear o envelope JSON-RPC. Implementacao:
`src/presentation/http/serializers/agent_rpc_retry_after.ts`.

### Controles de overload REST por agente

| Variavel                                        | Default     | Descricao                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SOCKET_REST_MAX_PENDING_REQUESTS`              | `10000`     | Limite global de requests REST correlacionadas pendentes                                                                                                                                                                                                                                                                                                 |
| `SOCKET_REST_AGENT_MAX_INFLIGHT`                | `32`        | Quantas requests simultaneas por `agentId` podem ficar em voo                                                                                                                                                                                                                                                                                            |
| `SOCKET_REST_AGENT_MAX_QUEUE`                   | `64`        | Quantas requests adicionais por `agentId` podem esperar fila                                                                                                                                                                                                                                                                                             |
| `SOCKET_REST_AGENT_QUEUE_WAIT_MS`               | `200`       | Tempo maximo de espera na fila por agente antes de rejeitar                                                                                                                                                                                                                                                                                              |
| `SOCKET_AGENT_PROTOCOL_READY_GRACE_MS`          | `100`       | Espera do [modo legado](../configuration.md#registro-e-prontidão-do-agente). Durante a espera, o hub pode retornar `503` com `Retry-After`.                                                                                                                                                                                                              |
| `SOCKET_REST_STREAM_PULL_WINDOW_SIZE`           | `256`       | Janela base por pull no REST materializado; o hub pode reduzir/clamp pelo que o agente anunciar como recomendado/maximo em capabilities                                                                                                                                                                                                                  |
| `SOCKET_REST_STREAM_PULL_MAX_WINDOW_SIZE`       | `256`       | Teto anunciado pelo hub em `agent:capabilities.extensions.maxStreamPullWindowSize` e aplicado como limite final de `rpc:stream.pull`; separa recomendacao e limite quando necessario                                                                                                                                                                     |
| `SOCKET_REST_SQL_STREAM_MATERIALIZE_MAX_ROWS`   | `1000000`   | Teto de linhas agregadas (resposta inicial + chunks) na materialização REST; `0` desativa (não recomendado em produção)                                                                                                                                                                                                                                  |
| `SOCKET_REST_SQL_STREAM_MATERIALIZE_MAX_CHUNKS` | `100000`    | Teto de frames `rpc:chunk` na materialização; `0` = ilimitado                                                                                                                                                                                                                                                                                            |
| `SOCKET_REST_SQL_STREAM_MATERIALIZE_MAX_BYTES`  | `268435456` | Teto agregado de bytes UTF-8 materializados (resposta inicial + chunks); protege contra linhas muito largas / JSONB grandes                                                                                                                                                                                                                              |
| `PAYLOAD_SIGN_OUTBOUND`                         | `false`     | Quando `true` e `PAYLOAD_SIGNING_KEY` definida, assina frames **emitidos** pelo hub (HMAC-SHA256).                                                                                                                                                                                                                                                       |
| `PAYLOAD_SIGNING_KEY_ID`                        | _(vazio)_   | Identificador da chave ativa usada para assinar/verificar `PayloadFrame.signature.key_id`. Quando definida, frames recebidos assinados **devem** trazer `signature.key_id` conhecido. Sem essa env e sem keyring anterior, o hub aceita assinaturas single-key sem `key_id`. Frames inbound **sem assinatura** continuam aceitos por defeito nesta fase. |
| `PAYLOAD_SIGNING_PREVIOUS_KEYS_JSON`            | `{}`        | Keyring JSON `{ "old-key-id": "secret" }`, aceito apenas para verificação inbound durante rotação.                                                                                                                                                                                                                                                       |
| `SOCKET_AGENT_INBOUND_CONTRACT_VALIDATION`      | `strict`    | Validação lógica pós-`PayloadFrame`: `strict` rejeita payload fora do contrato, `warn` registra métrica/log e continua, `off` desliga.                                                                                                                                                                                                                   |
| `SOCKET_AGENT_ACK_RETRY_ENABLED`                | `true`      | Reenvia o mesmo `rpc:request` quando falta ACK somente para requests elegíveis e idempotentes/seguras.                                                                                                                                                                                                                                                   |
| `SOCKET_AGENT_ACK_TIMEOUT_MS`                   | `1000`      | Janela para aguardar `rpc:request_ack` / `rpc:batch_ack` antes do retry.                                                                                                                                                                                                                                                                                 |
| `SOCKET_AGENT_ACK_MAX_RETRIES`                  | `1`         | Número máximo de reenvios por falta de ACK.                                                                                                                                                                                                                                                                                                              |
| `PAYLOAD_FRAME_MAX_GZIP_INPUT_BYTES`            | `524288`    | JSON UTF-8 maior que este valor nao passa por tentativa de gzip no hub (`cmp: none`); ate **10 MiB** no frame.                                                                                                                                                                                                                                           |

### Headers de rate limit

As rotas REST que usam `express-rate-limit` publicam `standardHeaders: true`,
ou seja, além do status `429` devolvem headers no formato padrão:

- `RateLimit-Limit`
- `RateLimit-Remaining`
- `RateLimit-Reset`

Para erros de overload do bridge por agente (`503` por fila cheia / queue wait
timeout), o servidor também pode devolver:

- `Retry-After` (segundos)
- `details.retry_after_ms` no body (ambiente não-produção)

> **Nota multi-réplica.** Os limitadores usam o store default em memória; em
> multi-pod o teto efetivo se multiplica pelo número de réplicas. Veja
> `docs/studies/scaling_and_roadmap.md` (seção “Rate limits HTTP em memoria”) para a
> recomendação de `Redis Store` quando justificar.

> Atualizacao Redis: quando `REST_RATE_LIMIT_REDIS_URL` esta configurado, o estado
> dos limitadores HTTP e compartilhado entre replicas e opera em
> fail-open/circuit-breaker se o Redis ficar indisponivel.

### Per-(client, agent) client_token storage

Cada par `(client, agent)` em `client_agent_accesses` agora tem uma coluna
opcional `client_token VARCHAR(512)` que guarda o **bearer token do cliente
final** usado pelo agente para autorizar SQL (`sql.execute params.client_token`
e aliases `clientToken` / `auth`). O cliente gerencia esse token via dois
endpoints REST dedicados:

- `GET  /api/v1/client/me/agents/{agentId}/client-token` — retorna
  `{ agentId, clientToken: string | null }`. `null` quando não há token
  armazenado. Requer acesso aprovado ao agente; senão `403 AGENT_ACCESS_DENIED`.
- `PUT  /api/v1/client/me/agents/{agentId}/client-token` — body
  `{ clientToken: string | null }`. String vazia é normalizada para `null`.
  Tamanho máximo do token: **512 chars** (mesmo cap da coluna). Não cria a
  linha de acesso — o cliente precisa primeiro ter o agente aprovado.

Os endpoints de listagem/detalhe (`GET /client/me/agents` e
`GET /client/me/agents/{agentId}`) **não** retornam o valor do token; em vez
disso expõem `hasClientToken: boolean` por agente. Isso evita que o token
vaze por listagens paginadas. O token é apagado automaticamente quando a linha
de acesso é removida (cascata por `client_id`/`agent_id`).

**Auditoria.** Toda escrita do token (set ou clear) gera uma linha em
`audit_events` com:

- `event_type` — `client_token.set` ou `client_token.cleared`
- `actor_user_id` — `clients.id` do cliente autenticado
- `actor_role` — `"client"`
- `direction` — `"control"`
- `agent_id` — agente alvo
- `payload_json` — `{ "len": <int>, "replacedExisting": <bool> }`

O **valor** do token nunca é persistido em `audit_events` (só `len` e
`replacedExisting`). Isso permite responder perguntas tipo "quem trocou o
token às 14h32?" sem expor a credencial em logs/auditoria.

O bridge REST continua aceitando `params.client_token` no body do comando
(`POST /api/v1/agents/commands`); o storage adicionado aqui é apenas para o
cliente persistir o valor entre sessões — o consumer pode ler com `GET` e
incluir manualmente em cada `sql.execute`, ou um SDK pode automatizar.

### Endurecimento HTTP do hub

Mudanças aplicadas no `app.ts` / middlewares para produção:

- **CORS multi-origem**: `CORS_ORIGIN` aceita lista por vírgula
  (`https://app.example.com,https://admin.example.com`); a origem é validada
  via callback e o `Access-Control-Allow-Credentials` só é habilitado quando
  há lista específica (não com `*`).
- **`/metrics`** (root e `/api/v1/metrics`) exige role `admin` (anteriormente
  qualquer usuário autenticado conseguia raspar).
- **`x-request-id`** ecoado apenas se casar `^[A-Za-z0-9._-]{1,128}$`; caso
  contrário, substituído por `crypto.randomUUID()` para mitigar log injection
  e header splitting.
- **`/health/ready`** faz probe `SELECT 1` no Postgres com timeout 1500 ms e
  retorna `503` + `status:"degraded"` em falha. `/health/live` continua sempre
  `200`. Em `NODE_ENV=test` o probe é omitido (in-memory repos).
- **`/uploads`** servido com `etag`, `maxAge: 7d`, `immutable`, `dotfiles:
deny`, `fallthrough: false`, `index: false`.
- **Cookies de refresh** (`refresh_token` user, `client_refresh_token` client)
  agora têm `Max-Age` derivado de `JWT_REFRESH_EXPIRES_IN`. Logout, mudança de
  senha (user + client) sempre limpam o cookie, mesmo quando a revogação no
  servidor falha — evita cookie órfão no navegador.
- **`credentialAuthRateLimit`** (25 req / 15 min) aplicado **apenas** nos
  endpoints de credencial. Endpoints autenticados como `/auth/me`,
  `/auth/password`, `/client-auth/me`, `/client-auth/password` deixaram de ser
  blanket-rate-limited. Auto-bypass em test runner para não bloquear
  integration tests.
- **Upload de thumbnail** valida magic bytes via `sharp().metadata()` (não
  confia no `Content-Type` do cliente). `MulterError` (size limit, etc.) vira
  `400 BAD_REQUEST` em vez de `500`.
- **`requireAuthAndActiveAccountSnapshot`** (lightweight) usado em rotas GET
  read-only (`/agents`, `/agents/catalog`, `/agents/catalog/:agentId`,
  `/me/agents`, `/users/:userId/agents`) — evita carregar `password_hash` e
  outros campos pesados do `User` em paths que só precisam de
  status/credentials_version. Mutações continuam usando o middleware completo.
- **`GET /api/v1/agents`** retorna apenas `{ agentId, userId, capabilities,
connectedAt, lastSeenAt }` por agente; o `socketId` interno do Engine.IO
  deixou de ser exposto.

---

## Resposta do agente - formato JSON-RPC v2

### sql.execute result

| Campo                | Tipo    | Sempre presente | Descricao                                                                                                                                                          |
| -------------------- | ------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `execution_id`       | string  | sim             | ID unico da execucao                                                                                                                                               |
| `started_at`         | string  | sim             | Inicio da execucao (ISO-8601)                                                                                                                                      |
| `finished_at`        | string  | sim             | Fim da execucao (ISO-8601)                                                                                                                                         |
| `rows`               | array   | sim             | Linhas retornadas                                                                                                                                                  |
| `row_count`          | integer | sim             | Total de linhas retornadas                                                                                                                                         |
| `returned_rows`      | integer | nao             | Linhas efetivamente retornadas (paginacao)                                                                                                                         |
| `affected_rows`      | integer | nao             | Linhas afetadas (INSERT/UPDATE/DELETE)                                                                                                                             |
| `truncated`          | boolean | nao             | True se resultado foi truncado por limite                                                                                                                          |
| `column_metadata`    | array   | nao             | Metadados das colunas retornadas                                                                                                                                   |
| `multi_result`       | boolean | nao             | True quando multi-result ativo                                                                                                                                     |
| `result_set_count`   | integer | nao             | Quantidade de result sets (multi-result)                                                                                                                           |
| `item_count`         | integer | nao             | Quantidade de items (multi-result)                                                                                                                                 |
| `result_sets`        | array   | nao             | Array de result sets (multi-result)                                                                                                                                |
| `items`              | array   | nao             | Array unificado de result sets e row counts                                                                                                                        |
| `pagination`         | object  | nao             | Presente apenas em requests paginadas                                                                                                                              |
| `stream_id`          | string  | nao             | Presente quando streaming ativo                                                                                                                                    |
| `sql_handling_mode`  | string  | nao             | Modo efetivo usado: `managed` ou `preserve` (v2.5+)                                                                                                                |
| `max_rows_handling`  | string  | nao             | Politica ativa para `max_rows` (ex.: `response_truncation`) (v2.5+)                                                                                                |
| `effective_max_rows` | integer | nao             | Limite efetivo de linhas apos negociacao (min entre solicitado e limite do transporte); util para debug e suporte (schema `rpc.result.sql-execute` no plug_agente) |

### sql.execute pagination

Objeto presente quando a requisicao inclui `page`+`page_size` ou `cursor`. A requisicao paginada deve usar SQL com **`ORDER BY` explicito** (ver regras em `command.params.options`).

| Campo               | Tipo    | Descricao                                        |
| ------------------- | ------- | ------------------------------------------------ |
| `page`              | integer | Pagina atual                                     |
| `page_size`         | integer | Tamanho da pagina                                |
| `returned_rows`     | integer | Linhas retornadas nesta pagina                   |
| `has_next_page`     | boolean | Se existe proxima pagina                         |
| `has_previous_page` | boolean | Se existe pagina anterior                        |
| `current_cursor`    | string  | Cursor da pagina atual (opcional)                |
| `next_cursor`       | string  | Cursor para proxima pagina (quando cursor ativo) |

### sql.executeBatch result

| Campo                 | Tipo    | Sempre presente | Descricao                    |
| --------------------- | ------- | --------------- | ---------------------------- |
| `execution_id`        | string  | sim             | ID unico do batch            |
| `started_at`          | string  | sim             | Inicio (ISO-8601)            |
| `finished_at`         | string  | sim             | Fim (ISO-8601)               |
| `items`               | array   | sim             | Resultado de cada comando    |
| `total_commands`      | integer | sim             | Total de comandos no batch   |
| `successful_commands` | integer | sim             | Comandos que tiveram sucesso |
| `failed_commands`     | integer | sim             | Comandos que falharam        |

### sql.executeBatch items[]

| Campo             | Tipo    | Descricao                              |
| ----------------- | ------- | -------------------------------------- |
| `index`           | integer | Indice do comando no array original    |
| `ok`              | boolean | Se o comando foi executado com sucesso |
| `rows`            | array   | Linhas retornadas                      |
| `row_count`       | integer | Total de linhas                        |
| `affected_rows`   | integer | Linhas afetadas                        |
| `error`           | string  | Mensagem de erro quando `ok: false`    |
| `column_metadata` | array   | Metadados das colunas                  |

### sql.cancel result

| Campo          | Tipo    | Descricao                    |
| -------------- | ------- | ---------------------------- |
| `cancelled`    | boolean | Se o cancelamento foi aceito |
| `execution_id` | string  | ID da execucao cancelada     |
| `request_id`   | string  | ID do request cancelado      |

### Formato de erro RPC

Quando o agente retorna erro, `response.item.error` segue:

| Campo                    | Tipo    | Obrigatorio | Descricao                       |
| ------------------------ | ------- | ----------- | ------------------------------- |
| `code`                   | integer | sim         | Codigo de erro JSON-RPC         |
| `message`                | string  | sim         | Mensagem do erro                |
| `data.reason`            | string  | sim         | Identificador estavel do motivo |
| `data.category`          | string  | sim         | Classe do erro para roteamento  |
| `data.retryable`         | boolean | sim         | Se retry automatico faz sentido |
| `data.user_message`      | string  | sim         | Mensagem amigavel para UI       |
| `data.technical_message` | string  | sim         | Detalhe tecnico para logs       |
| `data.correlation_id`    | string  | sim         | ID para correlacao de logs      |
| `data.timestamp`         | string  | sim         | Instante UTC (ISO-8601)         |

---

## Catalogo de erros RPC

### JSON-RPC padrao

| Codigo   | Descricao        | `reason`           |
| -------- | ---------------- | ------------------ |
| `-32700` | Parse error      | `json_parse_error` |
| `-32600` | Invalid request  | `invalid_request`  |
| `-32601` | Method not found | `method_not_found` |
| `-32602` | Invalid params   | `invalid_params`   |
| `-32603` | Internal error   | `internal_error`   |

### Transporte

| Codigo   | Descricao          | `reason`                                                                                                                                                                 | `retryable` |
| -------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| `-32001` | Authentication     | `authentication_failed` / `missing_client_token`                                                                                                                         | false       |
| `-32002` | Unauthorized       | `unauthorized` / `token_revoked` / `agent_actions_remote_disabled`; `sql.cancel` com credencial divergente usa `unauthorized` e `data.subreason` `cancel_token_mismatch` | false       |
| `-32008` | Timeout            | `timeout`                                                                                                                                                                | true        |
| `-32009` | Invalid payload    | `invalid_payload`                                                                                                                                                        | false       |
| `-32010` | Decoding failed    | `decoding_failed`                                                                                                                                                        | false       |
| `-32011` | Compression failed | `compression_failed`                                                                                                                                                     | false       |
| `-32012` | Network error      | `network_error`                                                                                                                                                          | true        |
| `-32013` | Rate limit         | `rate_limited` / `client_token_get_policy_rate_limited` / `agent_action_remote_rate_limited` / `outbound_response_capacity_exceeded`                                     | false       |
| `-32014` | Replay detected    | `replay_detected`                                                                                                                                                        | false       |

### Dominio SQL

| Codigo   | Descricao                  | `reason`                     | `retryable` |
| -------- | -------------------------- | ---------------------------- | ----------- |
| `-32101` | SQL validation failed      | `sql_validation_failed`      | false       |
| `-32102` | SQL execution failed       | `sql_execution_failed`       | false       |
| `-32103` | Transaction failed         | `transaction_failed`         | false       |
| `-32104` | Connection pool exhausted  | `connection_pool_exhausted`  | true        |
| `-32105` | Result too large           | `result_too_large`           | false       |
| `-32106` | Database connection failed | `database_connection_failed` | true        |
| `-32107` | Query timeout              | `query_timeout`              | true        |
| `-32108` | Invalid database config    | `invalid_database_config`    | false       |
| `-32109` | Execution not found        | `execution_not_found`        | false       |
| `-32110` | Execution cancelled        | `execution_cancelled`        | false       |

### Orientacao para clientes HTTP

- Exibir `error.data.user_message` ao usuario final.
- Oferecer "Tentar novamente" quando `error.data.retryable` for `true`.
- Registrar `error.data.correlation_id` nos logs para suporte.
- Nunca exibir `technical_message` ou stack traces ao usuario.
- `-32013` com `reason` `outbound_response_capacity_exceeded` significa que o
  agente ja aceitou trabalho e segurou capacidade de resposta porque o hub
  estava lento. A resposta ja aceita nao e descartada. Novas requests que
  ainda nao iniciaram dispatch recebem o mesmo codigo. Nao reescreva o SQL.

---

## Analise de gaps: REST vs Socket

Esta secao resume as diferencas relevantes entre o bridge REST e os canais
Socket do consumer. Os contratos detalhados continuam nas secoes anteriores
deste arquivo e em `docs/socket/socket_relay_protocol.md`.

### Recursos disponiveis no agente vs cobertura REST

| Recurso do agente                                                      | Socket status              | REST status       | Gap                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------- | -------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sql.execute`                                                          | implementado               | exposto           | -                                                                                                                                                                                                                                                                                                                                                         |
| `sql.executeBatch`                                                     | implementado               | exposto           | -                                                                                                                                                                                                                                                                                                                                                         |
| `sql.bulkInsert`                                                       | implementado               | exposto           | chunked `executeDirect` no agente e atomico; falha parallel/BCP pode deixar escrita parcial — nao retentar sem inspecionar a tabela                                                                                                                                                                                                                       |
| `sql.cancel`                                                           | implementado               | exposto           | hub aceita `client_token` / `clientToken` / `auth` e encaminha; ownership e `-32002` / `cancel_token_mismatch` sao do agente                                                                                                                                                                                                                              |
| `rpc.discover`                                                         | implementado               | exposto           | -                                                                                                                                                                                                                                                                                                                                                         |
| `client_token.getPolicy`                                               | implementado               | exposto           | -                                                                                                                                                                                                                                                                                                                                                         |
| PayloadFrame encode/decode                                             | implementado               | transparente      | -                                                                                                                                                                                                                                                                                                                                                         |
| Compressao GZIP (modo **auto** por defeito; `payloadFrameCompression`) | implementado               | transparente      | cliente escolhe `default` / `none` / `always` no body REST ou envelope relay                                                                                                                                                                                                                                                                              |
| Assinatura de payload (HMAC-SHA256)                                    | implementado               | opcional saida    | verificacao de frames **do** agente quando assinados; assinatura **de saida** do hub com `PAYLOAD_SIGN_OUTBOUND=true` e `PAYLOAD_SIGNING_KEY`. `PAYLOAD_SIGNING_KEY_ID` define a chave ativa; `PAYLOAD_SIGNING_PREVIOUS_KEYS_JSON` aceita chaves antigas apenas inbound. Com keyring, `signature.key_id` e obrigatorio.                                   |
| Token carrier (client_token/clientToken/auth)                          | implementado               | validado          | -                                                                                                                                                                                                                                                                                                                                                         |
| Paginacao (page/page_size)                                             | implementado               | exposto           | -                                                                                                                                                                                                                                                                                                                                                         |
| Paginacao (cursor keyset)                                              | implementado               | exposto           | -                                                                                                                                                                                                                                                                                                                                                         |
| `multi_result` (multiplos result sets)                                 | implementado               | validado          | -                                                                                                                                                                                                                                                                                                                                                         |
| `idempotency_key`                                                      | implementado               | validado          | -                                                                                                                                                                                                                                                                                                                                                         |
| `database` (override DSN)                                              | implementado               | validado          | -                                                                                                                                                                                                                                                                                                                                                         |
| `options.timeout_ms` / `options.max_rows`                              | implementado               | validado          | -                                                                                                                                                                                                                                                                                                                                                         |
| `options.execution_mode` (managed/preserve)                            | implementado               | validado          | -                                                                                                                                                                                                                                                                                                                                                         |
| `options.preserve_sql` (alias legado)                                  | implementado               | validado          | -                                                                                                                                                                                                                                                                                                                                                         |
| `options.prefer_db_streaming` (`sql.execute`)                          | implementado               | validado          | pass-through; elegibilidade, feature flag e roteamento final sao do agente                                                                                                                                                                                                                                                                                |
| `options.transaction` (batch)                                          | implementado               | validado          | -                                                                                                                                                                                                                                                                                                                                                         |
| `options.max_parallel_read_only_batch_items` (batch)                   | implementado               | validado          | pass-through; o agente aplica safety cap conforme pool/limites internos                                                                                                                                                                                                                                                                                   |
| `api_version` no request                                               | implementado               | exposto           | hub **preserva** `api_version` enviado pelo cliente; se ausente, usa `"2.11.2"` como fallback, alinhado ao profile anunciado em `agent:capabilities` (`plug-jsonrpc-profile/2.11.2`)                                                                                                                                                                      |
| `meta` no request (trace_id, traceparent)                              | implementado               | exposto           | hub preserva apenas os campos publicados pelo schema do `plug_agente` (`trace_id`, `traceparent`, `tracestate`, `request_id`, `agent_id`, `timestamp`); campos extras aceitos na entrada sao **stripados** antes do envio ao agente; o hub injeta/reescreve `request_id`, `agent_id`, `timestamp`, `trace_id`                                             |
| `meta.outbound_compression` (`none` / `gzip` / `auto`)                 | **no-op** no runtime atual | aceito + OpenAPI  | aceito por compatibilidade na entrada, mas **nao e encaminhado** ao agente; o `socket_communication_standard.md` (v2.8, _Nota operacional_) declara explicitamente que o agente **nao** suporta override de compressao por request                                                                                                                        |
| `api_version` na response                                              | implementado               | exposto           | serializer preserva `api_version` e `meta` do agente                                                                                                                                                                                                                                                                                                      |
| `meta` na response (agent_id, timestamp)                               | implementado               | exposto           | serializer preserva `meta` do agente                                                                                                                                                                                                                                                                                                                      |
| Batch max 32 itens                                                     | implementado               | validado          | servidor rejeita batches > 32 com 400                                                                                                                                                                                                                                                                                                                     |
| Capacidade de pendencias REST                                          | implementado               | validado          | limite global (`SOCKET_REST_MAX_PENDING_REQUESTS`) + limite/fila por agente (`SOCKET_REST_AGENT_MAX_INFLIGHT`, `SOCKET_REST_AGENT_MAX_QUEUE`, `SOCKET_REST_AGENT_QUEUE_WAIT_MS`) com `Retry-After` em overload                                                                                                                                            |
| Streaming chunked (`rpc:chunk`/`rpc:complete`)                         | implementado               | **materializado** | REST (`sql.execute` unico): hub faz pull interno, agrega linhas e devolve **uma** resposta HTTP (sem streaming progressivo). Um `SELECT` sem paginacao, cursor nem `multi_result` pode ser promovido a chunks no agente ao passar do menor entre 512 KiB e um quarto de `max_decoded_payload_bytes`. Socket /consumers continua com eventos em tempo real |
| Backpressure (`rpc:stream.pull`)                                       | implementado               | **interno**       | REST nao expoe pull ao cliente; o hub emite `rpc:stream.pull` com janela base em `SOCKET_REST_STREAM_PULL_WINDOW_SIZE`, sempre limitada por `SOCKET_REST_STREAM_PULL_MAX_WINDOW_SIZE` e pelo menor teto anunciado pelo agente. Controle fino permanece no Socket (`agents:stream_pull` / relay)                                                           |
| Delivery guarantee (`rpc:request_ack`)                                 | implementado               | exposto           | hub registra ack e marca `acked`; se o ACK nao chega, reemite o mesmo frame apenas para requests elegiveis e idempotentes/seguras, limitado por `SOCKET_AGENT_ACK_*`                                                                                                                                                                                      |
| Batch ack (`rpc:batch_ack`)                                            | implementado               | exposto           | hub registra acks para cada `request_id`; retry automatico de batch so ocorre quando todos os itens sao elegiveis, tem `id` e usam leitura segura ou `params.idempotency_key`                                                                                                                                                                             |
| Notification JSON-RPC (`id: null`)                                     | implementado               | exposto           | `id` omitido recebe UUID automatico (200); somente `id: null` em todos os itens retorna 202                                                                                                                                                                                                                                                               |
| Falha rapida em disconnect do agente                                   | implementado               | exposto           | pending requests REST do socket desconectado sao encerradas com 503 sem aguardar timeout; **novo** pedido REST com `id` correlacionavel contra agente catalogado sem socket devolve **200** + envelope normalizado `agent_offline` (`-32000`)                                                                                                             |
| Heartbeat (`agent:heartbeat`)                                          | implementado               | transparente      | o hub espelha `trace_id` em `hub:heartbeat_ack`. O agente so reinicia liveness quando o `trace_id` e a epoca da sessao ativa coincidem; ACK atrasado, duplicado ou de sessao anterior e descartado                                                                                                                                                        |
| Capabilities negotiation                                               | implementado               | transparente      | -                                                                                                                                                                                                                                                                                                                                                         |

### Limitacoes intencionais do canal REST

- nao ha streaming progressivo por HTTP; `sql.execute` com `stream_id` e
  materializado no hub e devolvido como resposta final unica
- o cliente HTTP nao controla `rpc:stream.pull`; esse fluxo e interno ao hub
- `rpc:request_ack` / `rpc:batch_ack` continuam observados para telemetria e troubleshooting;
  retry automatico existe apenas para comandos seguros/idempotentes, nao para notificacoes
- o estado de correlacao continua em memoria por processo; multi-instancia sem
  afinidade/shared state nao e o alvo atual

Quando precisares de `rpc:chunk`, `rpc:complete`, `stream_pull` explicito,
isolamento por conversa ou menor latencia por stream, usa `/consumers` com
`agents:*` ou `relay:*`.

### Comportamentos importantes mantidos pelo bridge

- `api_version` e `meta` do request sao preservados/mesclados antes do dispatch
- `api_version` e `meta` da response sao preservados pelo serializer
- batch JSON-RPC continua limitado a 32 itens
- `id: null` continua sendo notification; `id` omitido recebe UUID e aguarda resposta
- overload por agente responde com `503` e `Retry-After`
- agente catalogado offline (sem `/agents`) com pedido correlacionavel: `200` + `response.item.error` / batch items com `code: -32000`, `message: agent_offline`, `data.reason: agent_disconnected_at_dispatch`
- abort do cliente HTTP limpa a pending request sem deixar correlacao pendurada
- frame invalido do agente falha a request correlacionada imediatamente, sem esperar timeout

---

## Configuracao e tuning

Defaults e fonte de verdade das variaveis: `docs/configuration.md`.
Guia agregado de tuning e operacao: `docs/performance/performance_hub_agent.md`.
Metricas, traces e alertas: `docs/observability/observability.md`.

### Traces de latencia do bridge (`BRIDGE_LATENCY_TRACE_*`)

Para persistir tempos por fase do bridge, ative
`BRIDGE_LATENCY_TRACE_ENABLED=true`. Regras de amostragem, esquema da tabela,
metricas `plug_bridge_latency_trace_*` e exemplos de consulta ficam em
`docs/observability/observability.md`.

### REQUEST_BODY_LIMIT e tamanho de payload

O Express limita o body das requisicoes via `REQUEST_BODY_LIMIT` (default: `1mb`).
O PayloadFrame interno suporta ate 10MB (compressao e decodificacao).

Para comandos com `params.params` grandes (ex.: muitos parametros ou valores longos),
aumente o limite:

```bash
REQUEST_BODY_LIMIT=2mb   # ou 5mb conforme necessidade
```

O valor deve ser menor ou igual ao limite do PayloadFrame (10MB).

### Pub/sub customizado (REST ou Socket)

`POST /api/v1/client/me/socket-events` e um contrato separado do bridge RPC.
Ele nao envia comandos JSON-RPC ao agente e nao substitui
`POST /api/v1/agents/commands`. A rota permite que um `Client` autenticado
publique eventos de aplicacao `client:custom.*` para sockets `/consumers`
inscritos via `socket:event.subscribe`. A alternativa equivalente no Socket e
`socket:event.publish` (ver `docs/socket/socket_relay_protocol.md`).

O corpo JSON usa `{ eventName, payload, payloadFrameCompression? }`; multipart
usa o campo `event` com esse JSON e campos `files` repetidos para anexos inline
pequenos. O hub entrega um `PayloadFrame` no proprio `eventName`, com
`{ eventId, eventName, emittedAt, publisher, payload, attachments }`.
O campo `payload` e obrigatorio mesmo quando for `null`. Para retries HTTP,
envie `Idempotency-Key`: a mesma chave com o mesmo corpo reaproveita a resposta
`202` sem publicar de novo; a mesma chave com outro corpo retorna `409`.
A **mesma** chave e fingerprint partilham-se com `idempotencyKey` em `socket:event.publish` (mesmo `Client` JWT `sub`); ver `docs/socket/socket_relay_protocol.md`.
Campos de arquivo diferentes de `files` sao rejeitados.

Sem adapter distribuido do Socket.IO, a publicacao e local a replica que recebeu
o pedido (REST ou Socket). A resposta `202` ou o ack `socket:event.published` confirmam emissao local e incluem `recipients`; nao
confirma processamento pelo listener do cliente. O fan-out local pode ser
limitado por `REST_SOCKET_EVENT_MAX_RECIPIENTS`; nesse `503`, `details.retry_after_ms` segue `REST_SOCKET_EVENT_FANOUT_RETRY_AFTER_MS` (por defeito `2000`). Outro `503` raro: `REST_SOCKET_EVENT_IDEMPOTENCY_SERIALIZATION_MAX_KEYS` > 0 e demasiadas chaves de idempotencia **distintas** em voo no mesmo processo — o mesmo `retry_after_ms` e usado como sugestao de backoff (e o hub pode enviar `Retry-After` no REST). Falha ao codificar o `PayloadFrame` no fan-out local tambem devolve `503` / `SERVICE_UNAVAILABLE` com o mesmo `retry_after_ms`. O limitador HTTP desta rota usa `express-rate-limit` com `skipFailedRequests`: respostas com `statusCode >= 500` ao `finish` **nao** contam para a janela (decremento pos-resposta); `4xx` contam (paridade com o refund do publish via Socket so em falhas nao-4xx).

### Rate limit do endpoint commands

O endpoint `POST /api/v1/agents/commands` possui rate limit proprio, alem do global:

| Variavel                                    | Default         | Descricao                                                                                                                                                                  |
| ------------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `REST_AGENTS_COMMANDS_RATE_LIMIT_WINDOW_MS` | 60000           | Janela em ms (1 min)                                                                                                                                                       |
| `REST_AGENTS_COMMANDS_RATE_LIMIT_MAX`       | 100             | Max requests por janela por **utilizador** (JWT `sub`)                                                                                                                     |
| `REST_AGENTS_COMMANDS_RATE_LIMIT_IP_MAX`    | `0` (desligado) | Opcional: max por **IP** na mesma janela. `> 0` ativa um segundo limitador (ex.: `300` em NAT). Atras de proxy, configurar `trust proxy` no Express para `req.ip` correto. |

Ajuste conforme capacidade dos agentes e padrao de uso.

**Nota (Socket):** o evento `agents:command` no `/consumers` usa o **mesmo** body e validacao e um
rate limit **por Socket** com os **mesmos** `REST_AGENTS_COMMANDS_RATE_LIMIT_WINDOW_MS` e
`REST_AGENTS_COMMANDS_RATE_LIMIT_MAX` por JWT `sub` (contador separado do Express). Relay: `SOCKET_RELAY_RATE_LIMIT_*`.
Ver `docs/socket/socket_client_sdk.md`.

### Log de `id` JSON-RPC auto-atribuido

Quando o hub gera UUID para `id` omitido (`ensureJsonRpcIdsForBridge`), pode registrar um evento
estruturado para suporte:

| Variavel                     | Default | Descricao                                                                                                         |
| ---------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------- |
| `BRIDGE_LOG_JSONRPC_AUTO_ID` | `false` | Se `true`, emite **INFO** `bridge_jsonrpc_id_assigned` com `method`, `assigned_id` e opcionalmente `batch_index`. |

Em `NODE_ENV=development`, o mesmo evento e emitido em nivel **DEBUG** (via `console.debug`) sem
precisar da variavel — util para depuracao local sem poluir producao.

### Relay e auditoria

Consulte os [limites do transporte](../configuration.md#rest-bridge-e-auditoria-env)
e a [recuperação da auditoria Socket](../observability/observability.md#recuperação-da-auditoria-socket).

## Roadmap tecnico

A refatoração da ponte separou os fluxos de envio e de limpeza.
[`rpc_bridge.ts`](../../src/presentation/socket/hub/relay/rpc_bridge.ts)
compõe os manipuladores. Para investigar um comando, distinga o
[despacho REST e agents:command](../../src/presentation/socket/hub/relay/rpc_bridge_dispatch_command.ts)
do [despacho relay](../../src/presentation/socket/hub/relay/rpc_bridge_dispatch_relay.ts).
A [limpeza das pendências](../../src/presentation/socket/hub/relay/rpc_bridge_lifecycle.ts)
é compartilhada.

## Mapa de arquivos relevantes

Busque o método, evento ou sintoma no [índice de implementações](../implementacoes.md#rest-e-socketio).
Ele aponta para o código e os testes por fluxo, inclusive [SQL](../implementacoes.md#sql-e-persona-v2)
e [operação](../implementacoes.md#operação-e-desempenho).

## Persona-v2 SQL operation contract (in progress)

REST contract 1.2.0 adds sql.operation.execute, sql.operation.get and
sql.operation.cancel to the existing HTTP/Socket command validator and OpenAPI.
Existing command contracts remain valid. All three methods are in the transport
allow-list and parity matrix. Forwarding requires the live authenticated agent
registration advertising extensions.sqlOperations version 1 and protocol readiness.
REST/agents:command (including batches) and relay enforce this before dispatch and
again after queues/encoding, refusing socket replacement or capability downgrade.
CAPABILITY_UNAVAILABLE is fail-closed for old/missing/incompatible agents.

The 2026-10-31 homologation of agent 1.9.0+1 exercised this contract with the
persistent hub and all three database engines. The transport/recovery suite
passed ten tests: one synthetic socket case and nine native cases covering
interruption before, during and after commit for each engine. When running
both suites together, the synthetic child must receive only its loopback E2E
URL from the SQL-operation fixture settings. Keep the native manifest and crash
phase variables scoped to the recovery child.

The MCP checkout holds the report and revision inventory at
`docs/persona-v2/validation/2026-10-31-agente-1-9-0.md` and the adjacent JSON
file. Its recorded local source hashes include test changes beyond the Git
commits. Production acceptance remains governed by the
[coordinated release manifest](../../contracts/persona-v2-release.json).

### Proteções de ações e lotes na versão 2.3.0

- F07 usa `expected_definition_hash` com os 64 dígitos hexadecimais minúsculos da definição em `agent.action.validateRun` e `agent.action.run`. A sessão autenticada precisa anunciar `extensions.actionDefinitionGuard: 1`. Na prévia o Hub exige `definition_guard_version: 1`. Nos dois retornos de sucesso verifica o `action_id` e o `definition_snapshot_hash` no formato `sha256:<hash>`. A aprovação humana e a autorização ficam com os responsáveis de origem. A extensão não habilita o catálogo. A versão 1 recusa a combinação com `io` interativo.
- F08 aceita `sql.bulkInsert` e `sql.executeBatch` com `protectedOperation: 1`, `expectedSource` obrigatório e o plano completo de `sql.operation.execute`. A variante de inserção aceita apenas etapas `insert`. A variante de lote exige pelo menos uma escrita. O plano admite de uma a 32 etapas, respeita os limites negociados e preserva os comandos sem alterar SQL. `commands`, `rows`, opções de BCP e execução paralela pertencem aos formatos antigos e são recusados nessa variante.
- O detalhe do agente pode apresentar `sqlOperations.protectedBatch: 1`. Antes do envio, o Hub exige a capacidade na sessão autenticada vigente, com `sourceIdentity: 1`, versão 1 de operações, journal durável, transação única e replay automático desabilitado. `expectedStructure` exige ainda as extensões estruturais correspondentes. O agente controla permissão, identidade na conexão executora, consumo único e transação.
- Cada variante protegida exige uma chamada isolada com ID JSON-RPC explícito. São recusados notificações, arrays externos e agrupamentos de transporte. Troca de sessão ou perda da capacidade durante a preparação impede o envio. Não há reenvio por ACK perdido ou substituição pelo formato antigo. Desconexão ou timeout após envio exigem conciliação. Para SQL consulte `sql.operation.get` com a referência original. Para ações verifique a execução original. Uma resposta incerta não autoriza nova tentativa.

### Mensagem para recurso indisponível

As extensões I/O fiel e SQL verificam a conexão autenticada atual antes do dispatch.
Ausência de capacidade não comprova versão antiga: também pode indicar recurso
não anunciado ou desativado. HTTP retorna 409 e `CAPABILITY_UNAVAILABLE`.
REST, `agents:command` e `relay:rpc.accepted` preservam os metadados seguros em
`error.details`, inclusive em produção. Exemplo do objeto `error`:

```json
{
  "code": "CAPABILITY_UNAVAILABLE",
  "message": "Recurso agentActions.io v1 indisponível: o plug_agente consultado não anunciou suporte a este recurso. A solicitação não foi encaminhada para execução. Verifique a versão instalada, a habilitação e as aprovações locais do recurso; após corrigir, reconecte o agente. Não há reenvio automático nem alternativa que remova as garantias solicitadas.",
  "details": {
    "capability": "agentActions.io v1",
    "reason": "not_advertised",
    "origin": "agent",
    "phase": "preflight",
    "recovery": "local_intervention",
    "retryable": false,
    "effects_possible": false,
    "outcome_unknown": false
  }
}
```

`reason` distingue `not_advertised`, `disabled` (desativação explícita) e
`incompatible` (contrato, versão ou limites incompatíveis), além de
`session_changed` quando a conexão muda ou deixa de estar pronta antes do dispatch.
`origin:hub` indica
que a correção está no servidor. Após intervenção local e nova negociação,
o chamador decide se envia uma nova solicitação. Não há habilitação automática.

Uma resposta explícita JSON-RPC `-32601` significa método não implementado pelo
agente consultado. Preserve o código e oriente a verificar versão e suporte.
Não confunda essa recusa com timeout após dispatch, cujo resultado pode ser
incerto e exige consulta/reconciliação. Falta de autorização, aprovação local
ou ação inexistente também não comprova versão antiga.

Se a configuração local mudar **após a negociação**, o hub já pode ter encaminhado
a chamada. Nesse caso, leia `response.item.error.data` no resultado RPC. O agente
informa `failure_code: CAPABILITY_UNAVAILABLE`, `reason: disabled`, `origin: agent`
e `phase: preflight`. `user_message` orienta verificar a habilitação local e
reconectar. `effects_possible: false` e `outcome_unknown: false` se referem à
recusa desta chamada antes de acessar a ação. Uma capacidade omitida no registro
resulta em `not_advertised` no hub, inclusive quando a omissão decorre de uma flag.

No relay, uma recusa do hub chega em `relay:rpc.accepted` com `success: false`.
Correlacione `conversationId` e `clientRequestId` e encerre a espera nessa resposta.
Se a chamada foi aceita, aguarde `relay:rpc.response` para receber o resultado do agente.

The negotiated descriptor requires enabled:true, durableJournal:true,
singleSourceTransaction:true, automaticReplay:false and positive integer maxSteps,
maxAffectedRows, timeoutMs. Effective ceilings are the minima of agent and hub
(32 steps, 100000 directly affected rows, 300000 ms); exceeding a limit is refused,
never silently clamped. The optional extension owns version 1 independently from
the existing profile 2.11.2. Agent ENABLE_SQL_OPERATIONS homologation opt-in is
disabled by default and does not certify an engine or unlock deployment.

All requests use contractVersion: 1, stable operationId (UUID), fingerprint
(SHA-256), sourcePhysicalId (SHA-256 physical identity), database and the usual
technical client_token/clientToken/auth string. Null JSON-RPC IDs are refused.
Execution additionally declares maxAffectedRows (1..100000), timeoutMs
(1..300000) and 1..32 ordered steps. Transport timeout includes timeoutMs + 5000
within the existing bridge ceiling. The hub preserves SQL and never interprets it.

Each step declares id, effect (select/insert/update/delete), sql, params, outputs
and write affectedRows min/max. Optional expectedRows describes read conditions.
Params contain typed value scalars or step_output references to earlier declared
outputs; integers and decimals use strings to preserve precision. No scripts,
DDL effect, approval boolean or content edits in get/cancel envelopes.
Whole envelope is limited to 2 MiB UTF-8; SQL per step to 1 MiB.
SQL/physical-resource validation and authorization belong to MCP and agent.

Expected status metadata includes operationId, fingerprint, executionId,
state, directlyAffectedRows, updatedAt and optional completedAt. States distinguish
executando, cancelamento_solicitado, concluida, rollback_confirmado,
resultado_desconhecido and cancelada. Accepting cancellation does not confirm
rollback. Uncertain dispatch/commit must be queried/reconciled, never retried
automatically. SQL operations never enter ACK retry in either dispatch path.
After execute emission, timeout/disconnect returns SQL_OPERATION_OUTCOME_UNKNOWN
with retryable:false and outcome_unknown:true. directlyAffectedRows:null remains
explicit for indeterminate counts, including through agent replay serialization.
A separate agent journal cannot guarantee exactly-once commit.

Generated source: shared/validators/sql_operation.ts and
presentation/docs/swagger/sql_operation_schemas.ts. Compatibility baseline
was extended additively with an explicit minor version; no legacy removals.

Production Docker builds and npm run release:check require the coordinated
contracts/persona-v2-release.json acceptance. It remains ready:false with no
completed gates. Unit tests prove that removing/renaming gates cannot unlock
a partial release. Local TypeScript builds remain available for development.
The MCP development pin is now a base commit plus a reviewed SHA-256-pinned source snapshot, reproduced in CI before contract checking. It is explicitly not a claim that uncommitted changes exist in that base commit. Coordinated release remains blocked.

Isolated interoperability harness: RUN_DART_SQL_OPERATION_TRANSPORT=true,
FLUTTER_BIN=<Flutter executable>, then run vitest
tests/integration/sql_operation_dart_transport.integration.test.ts. It uses the
production Dart Socket.IO transport, hub dispatch/relay, real temporary SQLite
journal and simulated SQL transaction/policy; no configured user database is touched.
Eight calls preserve the same uncertain receipt without reopening/recommitting.
Four real-engine homologation gates remain separate and required.

### Capability de SQL consultável pelo Client

O detalhe autenticado `GET /api/v1/client/me/agents/{agentId}` inclui opcionalmente
`agent.sqlOperations`: `null` sem registro local compatível, ou
`{version:1,maxSteps,maxAffectedRows,timeoutMs}` com os tetos negociados.
A leitura acontece somente depois de autorizar o ClientAgentAccess e não expõe
credenciais ou o bloco bruto de capabilities. Trata-se de snapshot desta instância:
sticky routing continua relevante e o dispatch revalida o registro antes do envio.
Esse campo permite ao MCP fazer preflight antes de reivindicar uma preparação;
não publica skills, concede permissão ou certifica os motores. O MCP de
desenvolvimento usa REST v1 com publicação somente_parametros, aprovação quando
exigida e consulta de journal sem reexecução. Produção segue bloqueada.

### MCP REST contract 1.3.0

The generated subset now includes authenticated GET /client-auth/me for the
Client owner identity. Profile mutations are excluded from this consumer
contract. SQL operation transport is available only with exact compatible
agent capabilities; guarantees retain agentCapabilityRequired:true and
automaticRetry:false. No agent capability grants training or token authority.
The additive compatibility baseline tracks the new profile response fields.
Generation, baseline checks and MCP source snapshot reproduction must agree;
none enables the persona-v2 release manifest or deploy.

## Descoberta física da fonte — contrato 1.4.0 em desenvolvimento

`sql.describeSource` v1 é encaminhado por `POST /api/v1/agents/commands`,
`agents:command` e relay somente com `sourceDiscovery: 1` negociado pelo agente
pronto autenticado, inclusive revalidação da sessão viva antes do envio.
JWT Client, conta ativa e ClientAgentAccess continuam obrigatórios. Capability
é suporte técnico; não substitui policy nem treinamento publicado.

Params estritos: `contractVersion: 1`, `database` obrigatório e `client_token`.
Resposta: `contractVersion`, `database`, `dialect`, `identityHash`,
`identityKind` (`native`, `provisioned` ou `locator`), `engineVersion`, `verifiedAt`.
O schema publicado pelo agente em 24/10/2026 admite `dialect` somente como
`postgres`, `mssql` ou `sybase`. O validador do hub usa o mesmo conjunto em
`expectedSource` e no resultado de `sql.describeSource`
(`src/shared/validators/source_discovery.ts`).
Schemas gerados no OpenAPI e no contrato consumido pelo MCP. O hub não descobre
motor por heurística, abre banco, interpreta SQL nem reescreve dialeto.
O agente usa apenas metadados fixos na própria conexão e revalida sua policy.
Agentes antigos falham com CAPABILITY_UNAVAILABLE, sem fallback silencioso.
Não há SQL livre ou linhas de negócio neste método; ACK retry não é utilizado.

O MCP exige prova nativa para cadastro/execução, com exceção aprovada DV2-007:
SQL Anywhere usa UUID provisionado manualmente pelo DBA, identificado como
`provisioned` no contrato aditivo 1.6.0. Locator continua insuficiente e recusado.
O hub/agent runtime nunca cria ou repara o marcador. Principal técnico tem SELECT
mínimo sobre ele; cópias distintas exigem novo UUID offline antes de cadastrar.
Uma cópia preservando todos os metadados observáveis permanece indistinguível. Esta evolução ainda
não foi publicada. A descoberta tem conexão própria; o contrato 1.5.0 abaixo
vincula também a prova à conexão executora. Testes isolados e descoberta não
constituem aceite completo. Deploy permanece bloqueado.

## Paridade do contrato do agente — revisão 2026-10-24

A documentação de comunicação do `plug_agente` foi revista em 24/10/2026
contra handlers, negociação, OpenRPC e schemas locais. O perfil permanece
**2.11.2**. Não há método novo em `rpc.discover`. A revisão aperta o contrato
já encaminhado de descoberta e de operação SQL; não libera persona-v2.

Fontes no checkout irmão: `docs/communication/socket_communication_standard.md`,
`socket_communication_roadmap.md`, `socket_communication_backlog.md`,
`source_discovery.md`, `sql_operations.md` e `docs/communication/schemas/`.

O schema publicado passa a exigir, em `sql.describeSchema`, `offset` inteiro
(0..15) e `pageSize` inteiro (1..4), sem default. O escopo traz 1..16 recursos
únicos com `schema`, `name` e `type`; `schema` no pedido é string e nome nulo
é recusado. No resultado, `schema` pode continuar nulo. `offset` tem de caber
no escopo; essa conferência é do leitor do agente. A paginação de metadados é
independente da paginação de linhas SQL.

Dialetos ativos nos schemas de fonte e de operação: `postgres`, `mssql` e
`sybase`. `firebird` fica como evidência histórica e o agente atual o recusa.
SQL Anywhere 16 pode reportar estado de constraint por prova do catálogo
público no escopo; evidência incompleta ou não suportada permanece `unknown`.
O runtime do hub e do agente não cria nem repara o marcador reservado.

`SCHEMA_UNAVAILABLE` com JSON-RPC `-32603` é falha interna do agente quando um
schema obrigatório está ausente, ilegível ou inválido, inclusive acima do limiar
que pula a validação completa do payload. O hub preserva o `id` do pedido no
pass-through. `failureCode` e os tetos de 1 MiB UTF-8 por SQL e 2 MiB UTF-8 no
plano coincidem com o OpenAPI do hub. `maxLength` do JSON Schema conta
caracteres e não substitui o teto em bytes.

O validador do hub acompanha esse schema. `dialect` é `postgres`, `mssql` ou
`sybase`. `offset` e `pageSize` são obrigatórios. `resources[].schema` no pedido
é string; no resultado, `null` continua válido. O estreitamento entra no
contrato MCP **2.0.0** (`contracts/plug-mcp-rest-v2.json`). O artefato 1.15.0
permanece intacto. A adoção pelo MCP fica coordenada à parte. Produção
permanece bloqueada.

## Identidade na conexão executora — contrato 1.5.0

Campo opcional aditivo `expectedSource: {version:1,dialect,identityHash}` em
`sql.execute` e referências de `sql.operation.*`. Quando presente, exige
`sourceIdentity:1` negociado na sessão autenticada e pronta, também em batches
e após esperas assíncronas antes do envio. O detalhe Client do agente projeta
`sourceIdentity:1|null`. O MCP v2 exige esse campo, sem fallback legado.

O hub valida transporte e preserva a prova; não abre banco nem interpreta SQL.
O agente confirma a identidade admitida na conexão que executa: antes/depois de
SELECT, antes de iniciar a transação DML. Não há retry/replay automático.
`SOURCE_IDENTITY_MISMATCH` mantém sua origem e impede SQL de negócio; não é
erro para reescrever a consulta. get/cancel usam o journal sem abrir conexão
de negócio. O contrato gerado e o baseline aditivo incluem esse controle.

## Persistent persona chain fixture

The MCP runner launches the [hub companion](../../tests/fixtures/homologation/persona_chain_hub.cts)
from a private temporary session with `NODE_ENV=test` and an explicit
`PERSONA_CHAIN_MANIFEST`. Use the runner's isolated environment, never an
operational `.env`. The controller waits for `hub-ready.json` and writes
`hub-stop` to end the session. The default watchdog is 15 minutes. Manual
training requires an explicit expiry within two hours.

Run `npx vitest run tests/integration/persona_chain_hub.integration.test.ts`
in the hub to verify startup, authenticated approval, client login and the
three-agent catalog in memory. This check does not exercise SQL engines or
certify persistent restart.

The MCP contract check also verifies the reviewed hub revision. Use its
matching checkout for the full chain. A successful local companion test
does not change the reviewed revision.

The MCP isolated chain runner now defaults to PostgreSQL/Prisma for the hub,
using the dedicated loopback database `persona_chain_hub_test`, separate from
MCP control and business data.
Fixture ClientAgentAccess uses HTTP request and authenticated owner approval,
not direct repository grants. MCP and hub run as independent HTTP processes;
the runner restarts MCP, hub and the agent companion and verifies prior sources,
publications, grants and stable agent config/token IDs. The fixture persists agent
configuration in Drift and secrets through FlutterSecure with real Windows DPAPI,
redirecting only its support directory. Restart removes ODBC/JWT bootstrap. A
second agent restart checks unknown journals through hub RPC and durable duplicate
refusal, without relying on cached MCP receipts.
Explicit memory mode remains available, without persistent restart evidence.
Desktop bootstrap/installer and multi-process vault concurrency remain untested;
Redis/TLS, process crashes during commit and full platform
acceptance are not certified by this slice. Release stays blocked.

## Structural capability discovery

Contract 1.13.0 adds optional nullable sourceSchema and sourceConstraints version 1 to the authorized Client agent detail. Values come only from live local registration; absent, disconnected or unsupported versions return null. Discovery grants no execution authority. Dispatch revalidates JWT, ClientAgentAccess, technical policy and negotiated capabilities. List/catalog endpoints are unchanged. Production remains blocked.

## Structural SQL operation transport — contract 1.14.0

sql.operation.execute optionally carries expectedStructure with expectedSource.
It requires exact sqlOperations.structureGuard:1 plus sourceSchema/sourceIdentity
v1 on the authenticated ready agent; constraint expectations also require
sourceConstraints v1. The hub advertises support but exposes the guard in Client
detail only when actually negotiated. Old peers still serve supported ordinary
operations; they cannot receive a structural operation through fallback.

REST, agents:command, mixed batches and relay revalidate the capability before
emission, including after asynchronous waits. Unknown nullability or non-enabled
constraint expectations are refused by operation validation. SQL, metadata nulls
and the expectation are forwarded unchanged; the hub neither interprets SQL nor
opens a database. Verification runs on the agent's executing connection before
transaction begin and counts toward 32 native statements. No automatic retry.

MCP adapter support and the pinned contract are coordinated; this transport does
not publish a shared DML skill or grant execution. Durable safe refusal reasons,
qualified DML resources and MCP shared publication/preparation remain pending.
Production release stays blocked by all persona-v2 gates.

## Durable SQL operation failure code — contract 1.15.0

SqlOperationStatus accepts optional enumerated failureCode on cancelled, rolled-back or unknown outcomes. Preserve agent metadata; do not infer causes for older receipts, expose native diagnostic text, interpret SQL or repeat effects. The code is not a commit/rollback proof. Agent journal migration is additive; hub data is preserved. Production remains blocked.

## Evidências históricas de aceitação nativa

Os registros de ODBC, recuperação e bootstrap Windows de 15/10/2026 foram
reunidos no [arquivo de aceitação nativa](../archive/native_acceptance_2026-10-15.md).
São evidências datadas, não requisitos adicionais do contrato REST nem autorização
de publicação. Consulte a [matriz de sincronização](../plug_agente/communication_sync_plug_agente.md)
para o estado de alinhamento.
