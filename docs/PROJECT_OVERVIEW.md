# Plug Server — visão geral

O `plug_server` conecta aplicações ao `plug_agente` sem expor o agente
diretamente à internet. O hub autentica as partes, verifica permissões e
correlaciona cada pedido com a resposta. O agente executa a operação localmente.

[Implementações](implementacoes.md) · [Índice](README.md) · [Configuração](configuration.md) · [Regras de acesso](api/client_agent_business_rules.md)

## Papéis e acesso

| Participante | Responsabilidade |
| --- | --- |
| `User` | É o proprietário do agente. Decide pedidos de acesso e pode bloquear clientes ou revogar permissões. |
| `Client` | Autentica-se com identidade própria (`principal_type: "client"`) e solicita acesso por `agentId`. |
| Consumidor | Aplicação que envia comandos por HTTP ou Socket.IO com as permissões da identidade autenticada. |
| `plug_server` | Mantém o registro de conexões, negocia capacidades e aplica limites, prazos e auditoria. |
| `plug_agente` | Conecta-se ao hub, anuncia os recursos disponíveis e devolve resultados ou erros. |

O gestor do cadastro de um Client pode ser diferente do proprietário do
agente. O primeiro administra a conta em `/api/v1/me/clients`. O segundo
decide [pedidos de acesso](api/client_agent_business_rules.md#32-aprovarrejeitar)
em `/api/v1/me/client-access-requests` e gerencia os vínculos em
`/api/v1/me/agents/{agentId}/clients`. As [concessões de gestão](api/management_grants.md)
são opcionais e não autorizam a execução de SQL.

## Canais de comunicação

| Canal do consumidor | Quando usar | Entrega |
| --- | --- | --- |
| [REST](api/api_rest_bridge.md) | Integração HTTP simples | `POST /api/v1/agents/commands` agrega o resultado SQL em um único JSON. |
| [Datasets REST](integrations/datasets.md) | Importação de leituras aprovadas por Power BI, Excel, API externa ou servidor MCP | `POST /api/v1/datasets/{id}/execute` devolve uma página por vez. Exige credencial própria e publicação por canal. Desativado por padrão. |
| [Relay Socket.IO](socket/socket_relay_protocol.md) | Fluxo contínuo, controle de leitura ou isolamento por conversa | Eventos `relay:*` em `/consumers`, com `PayloadFrame` e `conversationId`. |
| [Socket.IO legado](socket/socket_client_sdk.md) | Manutenção de clientes que usam `agents:command` | Eventos `agents:*` em `/consumers`, com JSON lógico. |

A API usa o prefixo `/api/v1` e mantém `/auth/*` por compatibilidade.
Com o Swagger habilitado, consulte `/docs/`, `/docs.json` ou `/openapi.json`.
As métricas em `/metrics` e `/api/v1/metrics` exigem JWT com `role=admin`.

A [saída de processos remotos](api/api_rest_bridge.md#fluxo-rest-completo-de-io-fiel)
usa páginas persistidas por `readIo`, inclusive por REST com espera longa.
O consumidor pode escrever em stdin, fechar a entrada e retomar a leitura
por cursor. O streaming SQL usa eventos e controle de fluxo próprios.

### Socket em `/agents`

O agente usa o perfil `plug-jsonrpc-profile/2.11.2` no namespace `/agents`.

| Evento | Direção | Comportamento |
| --- | --- | --- |
| `agent:register` | Agente → hub | `PayloadFrame` com `agentId`, `timestamp`, `capabilities` e `profile` opcional. |
| `agent:register_error` | Hub → agente | JSON puro com `code`, `reason`, `message` e `details` opcional. Para `transient_failure` e `rate_limited`, reagende o registro. Para os demais motivos, reconecte. |
| `agent:session.superseded` | Hub → agente | JSON puro enviado à sessão substituída antes da desconexão. |
| `agent:capabilities` | Hub → agente | Anuncia `recommendedStreamPullWindowSize` e `maxStreamPullWindowSize` em `extensions`. |
| `agent:ready` | Agente → hub | Com `protocolReadyAck`, sinaliza prontidão com `agent_id`, `timestamp` e `protocol`. O formato legado aceita só `agent_id`. |
| `agent:heartbeat` | Agente → hub | `hub:heartbeat_ack` devolve `trace_id`. O agente confere a sessão e o identificador. Com `protocolReadyAck`, o heartbeat não substitui `agent:ready`. |
| `rpc:request` e `rpc:response` | Hub ↔ agente | JSON-RPC 2.0 em `PayloadFrame`. |
| `rpc:request_ack` e `rpc:batch_ack` | Agente → hub | Confirmam recebimento. O limite `SOCKET_AGENT_ACK_MAX_RETRIES` vale apenas para pedidos elegíveis. |
| `rpc:chunk` e `rpc:complete` | Agente → hub | Entregam o resultado em partes. Em encerramentos anormais, `terminal_status` indica `aborted` ou `error`. |
| `rpc:stream.pull` | Hub → agente | Controla `window_size` conforme a negociação e o teto `SOCKET_REST_STREAM_PULL_MAX_WINDOW_SIZE`. |

A notificação `agent.autoUpdate.diagnostics.push` usa `rpc:request` sem `id`.
A persistência depende de `AGENT_AUTO_UPDATE_DIAGNOSTICS_ENABLED=true`.
Ela fica fora de `rpc.discover` e da ponte do consumidor.

## Fluxo resumido

1. O agente usa `POST /api/v1/auth/agent-login`, conecta-se a `/agents` e envia `agent:register`.
2. O registro estabelece o vínculo em `AgentIdentity`. O hub rejeita conflito de proprietário ou de sessão. Em [reinstalações](runbooks/agent_installation_recovery.md), a credencial recuperada preserva o ID e os vínculos.
3. O hub negocia capacidades e aguarda a prontidão para sincronizar o perfil recebido ou consultar `agent.getProfile`. A negociação indica suporte técnico. A autorização do consumidor é verificada separadamente.
4. O consumidor autenticado envia o pedido. O hub valida o conteúdo, o acesso e os requisitos do agente antes de encaminhar o comando.
5. O agente devolve o resultado. O hub correlaciona a resposta e a entrega pelo canal de origem.

## Segurança e isolamento

Os papéis aceitos em cada namespace vêm de `SOCKET_AGENT_ROLES` e
`SOCKET_CONSUMER_ROLES`. O namespace padrão `/` rejeita conexões com
`NAMESPACE_DEPRECATED`. Se o token contém `agent_id`, o registro precisa
usar o mesmo identificador. Veja a [migração de namespaces](plug_agente/migracao_plug_agente_namespaces.md)
e a [configuração de assinatura de PayloadFrame](configuration.md#assinatura-do-payloadframe).

## Desconexão e reconciliação

A reconexão descarta capacidades e confirmações da sessão anterior.
O hub encerra pendências REST com 503 e pode informar `AGENT_DISCONNECTED`
no relay. Desconectar o consumidor não cancela uma ação de I/O fiel.

**Nunca reenvie automaticamente uma mutação com resultado incerto.**
Os métodos `sql.operation.execute`, `sql.operation.get` e `sql.operation.cancel`
ficam fora das retransmissões por ACK. Após o envio de
`sql.operation.execute`, timeout ou desconexão pode produzir
`SQL_OPERATION_OUTCOME_UNKNOWN` com `retryable: false`. Consulte
`sql.operation.get` e [reconcilie o resultado](api/api_rest_bridge.md#persona-v2-sql-operation-contract-in-progress).

## Persistência

O PostgreSQL mantém identidades, vínculos, pedidos de acesso e auditoria.
O registro de conexões, pedidos pendentes, conversas relay e streams ficam
na memória de cada processo. Quando configurado, o Redis permite
[presença e encaminhamento entre réplicas](adrs/0010-agent-hub-presence-redis.md),
limites compartilhados, integração com o adaptador Socket.IO e
[fila de eventos](infrastructure/redis_streams_agent_backlog.md).

A [fila local de auditoria](observability/observability.md#fila-persistente-opcional)
é opcional. Recupera eventos persistidos pela réplica, sem restaurar sessões
ou reenviar comandos.

Veja as [implicações para múltiplas instâncias](studies/scaling_and_roadmap.md)
e o [guia de observabilidade](observability/observability.md).
