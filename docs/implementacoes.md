# Índice de implementações

Na raiz, use `rg -i 'termo' docs/implementacoes.md`. Para ver só os assuntos,
use `rg -o --replace '$1' '^- \*\*([^*]+)' docs/implementacoes.md`.
Cada linha reúne uma tarefa, a referência, o ponto de entrada e uma verificação
inicial. Os links de código são relativos a este arquivo. Para rodar um teste
na raiz, use o caminho a partir de `tests/`, por exemplo
`npx vitest run tests/unit/application/services/agent_profile_sync.service.test.ts`.
Para scripts como `test:gestao-f01`, use `npm run` seguido do nome no [pacote](../package.json).

Este mapa descreve o checkout, sem atestar publicação ou aprovação. Use recursos
isolados e confira os testes ignorados. Siga as [regras](../AGENTS.md).

Para retomar uma implementação, confira `git status -sb` e o diff dos arquivos
da tarefa. Se precisar do histórico, limite-o a `git log -3 --oneline -- caminho`.
Ao repassar o trabalho, informe a tarefa, a revisão ou mudanças locais, a
verificação realizada e a pendência. Mantenha evidências datadas fora do índice.

[Contas](#contas-e-acesso) · [Agente](#agente-e-instalação) · [REST e Socket](#rest-e-socketio) · [SQL](#sql-e-persona-v2) · [Gestão](#gestão-mcp) · [Operação](#operação-e-desempenho)

## Contas e acesso

- **Login, JWT, refresh User** · [Sessões](api/user_status.md#api-behaviour) · [auth](../src/application/services/auth.service.ts) · [HTTP](../tests/integration/auth.integration.test.ts)
- **Client, senha, cadastro e e-mail F01** · [Estados](api/user_status.md#client-account-status-clientstatus) · [login](../src/application/services/client_auth.service.ts) e [URLs de retorno](../src/application/services/mcp_email_return_urls.ts) · `test:gestao-f01`
- **H01, bloqueio, reativação, authorityVersion, admin F09** · [Transições](api/user_status.md#transitions) · [política](../src/domain/policies/account_authority.policy.ts) · [limites de autoridade](../tests/unit/application/services/h01_authority_boundary.test.ts) e `test:gestao-f09`
- **Socket, cache de autorização, socket_auth_snapshot_ttl_ignored_for_authority** · [TTL](performance/performance_hub_agent.md#snapshots-de-auth--agent-access) · [política](../src/presentation/socket/auth/socket_authority_snapshot.ts) · [teste](../tests/unit/presentation/socket/auth/socket_authority_snapshot.test.ts)
- **Revogação, ACCOUNT_BLOCKED, Socket** · [Efeitos](api/client_agent_business_rules.md#4-bloqueio-revogacao-e-efeito-em-socket) · [conta ativa](../src/presentation/socket/auth/ensure_socket_active_account.ts) · [handshake](../tests/integration/auth_socket_blocked.integration.test.ts)
- **Proprietário, ClientAgentAccess, acesso F02** · [Pedido](api/client_agent_business_rules.md#31-solicitar-acesso) · [serviço](../src/application/services/client_agent_access_request.service.ts) · `test:access-flow` e `test:gestao-f02`
- **H02, aprovação, token, retry, roundId** · [Decisões por rodada](api/management_mcp.md#decisões-por-rodada) · [ciclo](../src/application/services/client_agent_access_cycle.service.ts) e [decisão](../src/application/services/client_agent_access_decision.service.ts) · [teste do ciclo](../tests/unit/application/services/client_agent_access_cycle.service.test.ts)
- **client_token, getPolicy** · [Credencial por par](api/api_rest_bridge.md#per-client-agent-client_token-storage) · [serviço](../src/application/services/client_agent_token.service.ts) · [armazenamento](../tests/unit/application/services/client_agent_access.service.client_token.test.ts)
- **PWA, Web Push, offline F05** · [Rotas](pwa.md) · [autorização](../src/application/services/pwa_offline_authorization.service.ts) e [envio](../src/application/services/pwa_push.service.ts) · `test:gestao-f05`

## Agente e instalação

- **agent-login, agent:register, agent:ready, heartbeat** · [Eventos](PROJECT_OVERVIEW.md#socket-em-agents) · [registro](../src/presentation/socket/hub/handlers/agent_register.handler.ts) e [prontidão](../src/presentation/socket/hub/register_agent_socket_handlers.ts) · [sessão](../tests/integration/agent_session_policy.integration.test.ts)
- **protocolReadyAck, protocol_not_ready, agent:ready** · [Prontidão](configuration.md#registro-e-prontidão-do-agente) · [registro](../src/presentation/socket/hub/registries/agent_registry.ts) · [teste](../tests/unit/presentation/socket/hub/agent_registry.test.ts)
- **Recuperar agentId, recover-installation, SESSION_ACTIVE, F10** · [Sequência](runbooks/agent_installation_recovery.md#sequência-para-quem-integra-o-agente) · [rotação](../src/application/services/agent_installation.service.ts) e [reserva](../src/presentation/socket/hub/handshake/agent_installation_lease.ts) · [dependências](../tests/integration/agent_installation.integration.test.ts) e [escopo F10](gestao-f10.md)
- **Provisório, provisional_hash, refresh, agent.getProfile, AGENT_DOCUMENT_CONFLICT** · [Critérios de exclusão](runbooks/agent_installation_recovery.md#quando-o-provisório-pode-ser-excluído) · [origem do RPC](../src/presentation/socket/hub/handshake/registration_pull.ts), [JWT](../src/application/services/user_auth_helpers.ts) e [transação](../src/infrastructure/repositories/prisma_agent_installation.repository.ts) · [regressões](../tests/integration/agent_session_policy.integration.test.ts) com `CONTAINER_PERSISTENCE_MODE=prisma` e PostgreSQL descartável
- **agent.getHealth, AGENT_HEALTH_POLL, piggyback** · [Sondagem](configuration.md#sondagem-de-saúde-do-agente) · [agendamento](../src/presentation/socket/hub/scheduling/agent_health_poll_scheduler.ts) · [teste](../tests/unit/presentation/socket/hub/scheduling/agent_health_poll_scheduler.test.ts)
- **Perfil, profileVersion, reconciliação** · [Procedimento](runbooks/agent_profile_reconciliation.md) · [sincronização](../src/application/services/agent_profile_sync.service.ts) · [teste](../tests/unit/application/services/agent_profile_sync.service.test.ts)
- **Catálogo, visibilidade F03** · [Propriedade](api/client_agent_business_rules.md#2-ownership-e-fonte-de-verdade) · [política](../src/application/policies/agent_visibility.policy.ts) e [consulta](../src/application/services/agent_catalog.service.ts) · `test:gestao-f03`

## REST e Socket.IO

- **Datasets, Power BI, Excel, servidores MCP, API externa, sqlGuardedPagination** · [Arquitetura e autorização](integrations/datasets.md) · [rotas](../src/presentation/http/routes/datasets.routes.ts) · [leitura](../src/application/datasets/dataset_reader.ts) · [teste PostgreSQL e Socket](../tests/integration/datasets.postgres.ts)
- **Datasets, max_rows, pageSize, cursor, SQL_READ_ONLY_UNAVAILABLE** · [Limite por página](integrations/datasets.md#limite-de-linhas-por-página) · [comando](../src/application/datasets/dataset_templates.ts) · [regressão](../tests/unit/application/datasets/dataset_reader.test.ts)
- **Desempenho de Datasets, Vendas e Estoque** · [Medição por extração](integrations/datasets.md#benchmark-de-datasets) · [benchmark](../tests/performance/datasets.bench.ts) · [comparador](../tests/performance/dataset_bench_report.ts)
- **Datasets, diagnóstico de p95, Estoque/250, controle A/A** · [Protocolo e evidências](integrations/datasets.md#diagnóstico-pareado-de-datasets) · [executor](../tests/performance/run_dataset_comparison.mjs) · [decisão](../tests/performance/dataset_bench_decision.ts)
- **Vendas em Release, SQL Anywhere 16, limite de 1.200 RPCs** · [Resultados e protocolo de comparação](integrations/plano_datasets.md#desempenho-com-o-agente-em-release)
- **Datasets, 429, Retry-After, -32013** · [Vazão e cursores](integrations/datasets.md#controle-de-vazão-por-agente) · [janela por agente](../src/application/datasets/dataset_rate_limit.ts) · [testes](../tests/unit/application/datasets/dataset_reader.test.ts)
- **Plano de Datasets, revisão 6, Vendas, Estoque, SQL Anywhere** · [Entregas e homologação](integrations/plano_datasets.md) · [modelos](../src/application/datasets/dataset_templates.ts) · [transição H01/H02](api/management_migrations.md)
- **OpenAPI, Swagger, contrato de execução plug_mcp** · [Versionamento](api/api_rest_bridge.md#contrato-versionado-do-plug_mcp) · [rotas](../src/presentation/http/routes/index.ts) e [gerador](../scripts/generate-plug-mcp-contract.ts) · `contract:check` e `test:contract`
- **POST /agents/commands, agents:command, clientRequestId, JSON-RPC, traceparent, tracestate** · [Entrada](api/api_rest_bridge.md#request-body) · [HTTP](../src/presentation/http/controllers/agents.controller.ts) e [Socket](../src/presentation/socket/consumers/agents_command.handler.ts) → [execução comum](../src/application/agent_commands/execute_agent_command.ts) · [contrato](../tests/contract/agent_bridge_parity.contract.test.ts)
- **404, 499, 503, commandDispatched, outcomeUnknown, agent_offline, agent_command_failure** · [Códigos](api/api_rest_bridge.md#erros-http-proxy) · [Logs](observability/observability.md#falhas-em-comandos-rest-e-socket) · [Autorização e rota](../src/application/agent_commands/execute_authorized_agent_command.ts) · [Teste com duas réplicas](../tests/integration/rest_profile_multi_replica.integration.test.ts)
- **Erros HTTP, RPC, 503, fila REST** · [Sobrecarga](api/api_rest_bridge.md#controles-de-overload-rest-por-agente) · [fila](../src/presentation/socket/hub/relay/rest_agent_dispatch_queue.ts) e [pendências](../src/presentation/socket/hub/registries/rest_pending_requests.ts) · [limites](../tests/unit/presentation/socket/hub/rest_agent_dispatch_queue.test.ts)
- **Stream REST, chunks, materialização** · [Limites](configuration.md#rest-bridge-e-auditoria-env) · [materialização](../src/presentation/socket/hub/relay/rest_sql_stream_materialize.ts) · [teste](../tests/unit/presentation/socket/hub/rest_sql_stream_materialize.test.ts)
- **SQL em blocos, row_count, BIGINT, aliases, gzip colunar** · [Contrato](api/api_rest_bridge.md#chunks-colunares-do-agente-profile-2112) · [agregação](../src/application/agent_commands/merge_sql_stream_rpc_response.ts) · [teste de transporte](../tests/unit/presentation/socket/hub/rpc_bridge_columnar.test.ts)
- **PayloadFrame, compressão e assinatura** · [Formato](socket/socket_client_sdk.md#estrutura-do-payloadframe) e [rotação](runbooks/payload_signing_key_rotation_runbook.md) · [codec](../src/shared/utils/payload_frame.ts) · [assinatura](../tests/unit/shared/utils/payload_frame.signature_key_id.test.ts)
- **Relay, relay:rpc.request, conversationId, correlação** · [IDs](socket/socket_relay_protocol.md#correlacao-de-ids-no-relay) · [entrada](../src/presentation/socket/consumers/relay_rpc_request.handler.ts) e [dispatch](../src/presentation/socket/hub/relay/rpc_bridge_dispatch_relay.ts) · [teste](../tests/unit/presentation/socket/hub/rpc_bridge_dispatch_relay.test.ts)
- **rpc:request, rpc:response, ACK, dispatch** · [Eventos](PROJECT_OVERVIEW.md#socket-em-agents) e [reenvio](configuration.md#confirmação-de-recebimento) · [envio](../src/presentation/socket/hub/relay/rpc_bridge_dispatch_command.ts) e [retorno](../src/presentation/socket/hub/relay/rpc_bridge_agent_inbound.ts) · [teste](../tests/unit/presentation/socket/hub/rpc_bridge_agent_inbound.test.ts)
- **Relay, client_request_id, idempotência** · [Deduplicação](socket/socket_relay_protocol.md#semantica-de-idempotencia-relayrpcaccepted) · [registro](../src/presentation/socket/hub/registries/relay_idempotency_store.ts) · [teste](../tests/unit/presentation/socket/hub/relay_idempotency_store.test.ts)
- **Relay, stream.pull, créditos e backpressure** · [Controle de fluxo](socket/socket_relay_protocol.md#confiabilidade-e-desempenho-aplicados) · [estado](../src/presentation/socket/hub/relay/relay_stream_flow_state.ts) · [drenagem](../tests/unit/presentation/socket/hub/relay_stream_drain_backpressure.test.ts)
- **Pub/sub, socket-events, client:custom F06** · [Eventos](socket/socket_client_sdk.md#pubsub-customizado-rest-ou-socket) · [publicação](../src/application/services/client_socket_event_publish.service.ts) · `test:gestao-f06`
- **Ações remotas, agent.action, I/O, readIo F07** · [Fluxo REST](api/api_rest_bridge.md#fluxo-rest-completo-de-io-fiel) e [cliente](plug_agente/remote_action_io_specification.md#reference-client) · [validação](../src/shared/validators/action_io.ts) · [exemplos](../tests/contract/action_io_rest_examples.contract.test.ts) e `test:gestao-f07`

## SQL e persona-v2

- **Homologação MCP, persona_chain_hub** · [Sessão isolada](api/api_rest_bridge.md#persistent-persona-chain-fixture) · [auxiliar](../tests/fixtures/homologation/persona_chain_hub.cts) · [teste HTTP em memória](../tests/integration/persona_chain_hub.integration.test.ts)
- **Delegação Client, persona-delegations** · [Limites](api/client_agent_business_rules.md#delegação-de-identidade-client-para-persona-v2) · [serviço](../src/application/services/client_delegation.service.ts) · [integração](../tests/integration/client_delegation.integration.test.ts)
- **sql.describeQuery, read_only e column_metadata** · [Consultas protegidas](api/api_rest_bridge.md#consultas-protegidas) · [negociação](../src/application/agent_commands/sql_operation_transport_guard.ts) · [resultados](../src/shared/validators/sql_query_metadata.ts) · [testes](../tests/unit/presentation/socket/hub/sql_operation_transport.test.ts)
- **sql.execute, sql.executeBatch, batch JSON-RPC F08** · [SQL](api/api_rest_bridge.md#sqlexecute) e [lotes](api/api_rest_bridge.md#batch-json-rpc-nativo-array-em-command) · [comando](../src/shared/validators/agent_command.ts) · `test:gestao-f08`
- **F07/F08, expected_definition_hash, protectedOperation, protectedBatch** · [Proteções de ações e lotes](api/api_rest_bridge.md#proteções-de-ações-e-lotes-na-versão-230) · [guarda](../src/application/agent_commands/command_transport_guard.ts) · `test:gestao-f07` e `test:gestao-f08`
- **sql.operation, ACK, timeout, journal** · [Resultado incerto](PROJECT_OVERVIEW.md#desconexão-e-reconciliação) · [guarda de transporte](../src/application/agent_commands/sql_operation_transport_guard.ts) · [despacho](../tests/unit/presentation/socket/hub/sql_operation_transport.test.ts)
- **sql.describeSource, expectedSource, sourceIdentity** · [Identidade](api/api_rest_bridge.md#identidade-na-conexão-executora--contrato-150) · [validação](../src/shared/validators/source_discovery.ts) · [descoberta](../tests/unit/application/agent_commands/source_discovery.test.ts)
- **sql.describeSchema, expectedStructure, sourceConstraints** · [Inspeção](plug_agente/README.md#inspeção-estrutural-persona-v2) · [validação](../src/shared/validators/source_schema.ts) · [estrutura](../tests/unit/application/agent_commands/source_schema.test.ts)

## Gestão MCP

- **Diretório global, proprietários, transferência, reativação, auditoria, aparelhos** · [Uso](api/admin_directory.md) · [Diretório](../src/presentation/http/routes/admin_directory.routes.ts) · [Atividade](../src/presentation/http/routes/admin_activity.routes.ts) · [Teste](../tests/integration/admin_directory.integration.test.ts)
- **Contrato de gestão, projeção V01** · [Versões](api/management_mcp.md#versões-e-prefixos) · [gerador](../scripts/generate-plug-mcp-management-contract.ts) · `contract:management:check` e [cobertura](../tests/contract/management_openapi_coverage.contract.test.ts)
- **H03, management-grants, MCP_MANAGEMENT_ENABLED** · [Emissão e revogação](api/management_grants.md#gestão-humana) · [rotas](../src/presentation/http/routes/management.routes.ts) e [concessões](../src/application/services/management_grant.service.ts) · [teste](../tests/unit/application/services/management_grant.service.test.ts)
- **H03, /management/agents, /management/access-requests** · [Leitura](api/management_grants.md#leitura-delegada) e [pedidos](api/management_grants.md#pedidos-delegados) · [serviço](../src/application/services/management_surface.service.ts) · [HTTP](../tests/integration/management_surface.integration.test.ts)
- **Migrações Prisma, H01–H03, expansão e contração** · [Escolha do procedimento](api/management_migrations.md#escolher-o-caminho) · [migrador](../prisma/management-deploy.mjs) · [pré-requisitos de test:management-expand](api/management_migrations.md#regressão-local)
- **Ensaios de gestão, Q01, I02, I03** · [Réplicas](gestao-q01-harness.md), [processo isolado](api/gestao-i02-isolated.md) e [cobertura](gestao-i03.md) · [testes PostgreSQL e Redis](../tests/integration/gestao_replicas.integration.test.ts) · [auditoria de skips e evidências da CI](api/management_mcp.md#evidência-pendente-por-caso) · [manifesto](../scripts/management-skip-evidence.json)

## Operação e desempenho

- **Ambiente, Node, CI e imagens** · [Atualização](configuration.md#atualizar-o-node-do-servidor) · [versão](../.nvmrc) e [CI](../.github/workflows/ci.yml) · `check:image-pins`
- **Health, live, ready, diagnóstico F04** · [Endpoints](observability/observability.md#endpoints) · [controlador](../src/presentation/http/controllers/health.controller.ts) · `test:gestao-f04`
- **Nginx, upstream, troca e rollback** · [Procedimento](infrastructure/nginx_production.md#troca-de-versão-sem-parar-o-proxy) · [troca](../deploy/nginx/switch-hub.sh) · [ensaio isolado](../deploy/nginx/test-switch.sh)
- **Desconexão, shutdown, SIGTERM** · [Pendências](PROJECT_OVERVIEW.md#desconexão-e-reconciliação) · [processo](../src/server.ts) e [sockets](../src/socket_lifecycle.ts) · [ciclo de vida](../tests/unit/socket_shutdown_lifecycle.test.ts)
- **429, quotas, rate limit HTTP** · [Limites](limits/limites_acesso_e_quotas.md) · [middleware](../src/presentation/http/middlewares/rate_limit.middleware.ts) · [chaves](../tests/unit/presentation/http/middlewares/agents_commands_rate_limit_keys.test.ts)
- **isHubConnected, presença, agente offline** · [Lista e detalhe](api/client_agent_business_rules.md#34-consultar-agentes-aprovados) · [resolução](../src/presentation/socket/hub/agent_hub_connection.ts) · [teste](../tests/unit/presentation/socket/hub/agent_hub_connection.test.ts)
- **Redis, presença e múltiplas réplicas** · [Escopo do relay](socket/socket_relay_protocol.md#modelo-multi-replica-p1) · [roteamento](../src/infrastructure/redis/presence/agent_hub_presence_resolve_routes.ts) · [integração](../tests/integration/agent_hub_presence_redis.integration.test.ts)
- **Redis Streams, backlog** · [Fila](infrastructure/redis_streams_agent_backlog.md) · [stream](../src/infrastructure/redis/event_stream/agent_event_stream.ts) · [teste](../tests/unit/infrastructure/redis/agent_event_stream.test.ts)
- **Auditoria individual, rest:command, agents:command, rpc_error** · [Campos e limites](observability/observability.md#auditoria-individual-de-comandos) · [classificação](../src/application/agent_commands/command_audit.ts) · [testes](../tests/unit/application/agent_commands/command_audit.test.ts)
- **Auditoria Socket, audit_events, falha PostgreSQL** · [Recuperação](observability/observability.md#recuperação-da-auditoria-socket) · [serviço](../src/application/services/socket_audit.service.ts) · [persistência](../tests/integration/socket_audit_persistence.integration.test.ts)
- **Spool, WAL, fila durável, pico 951** · [Reinício](observability/observability.md#gravação-imediata-e-reinício) e [capacidade](observability/observability.md#capacidade-por-réplica) · [disco](../src/infrastructure/persistence/socket_audit_spool.ts) · [falhas](../tests/unit/application/services/socket_audit_durable.test.ts) e [carga](../tests/unit/presentation/socket/hub/relay_audit_peak.test.ts)
- **Métricas, Prometheus, alertas de auditoria** · [Resposta](observability/observability.md#monitoramento-e-resposta) · [renderização](../src/presentation/http/controllers/metrics_renderer.ts) e [alertas](observability/alerts/socket_audit.yml) · [promtool](observability/alerts/socket_audit.test.yml)
- **Benchmark REST, p95, CI** · [Ambiente isolado](performance/e2e_benchmark_hub_agent.md#harnesses-atuais-e-limites-de-cobertura) e [comparação](performance/load_testing.md#evidência-de-uma-melhoria) · [cenários](../tests/performance/rest_api_bench_groups.ts) · `test:perf:rest-api`
- **Benchmark REST instável, A/A, confirmação, p99 e GC** · [Decisão e diagnóstico](performance/rest_benchmark_diagnostics.md) · [executor](../scripts/run-rest-bench-comparison.mjs) · [regras de decisão](../tests/performance/rest_api_bench_decision.ts)
- **Benchmark Socket, latência, throughput** · [Carga](performance/load_testing.md#socketio) · [cenários](../tests/performance/socket_bridge_bench.test.ts) · `test:perf:socket-bridge`
- **Publicação, release, persona-v2** · [Condições](../README.md#histórico-e-publicação) · [manifesto](../contracts/persona-v2-release.json) · `changelog:check` e `persona:release-check`
