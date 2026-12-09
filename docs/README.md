# Documentacao do `plug_server`

**Papel deste ficheiro:** indice e ordem de leitura. Visao de produto e canais:
[PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md).

## Como navegar

1. [PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md) — papeis, canais, estado atual.
2. [api/client_agent_business_rules.md](api/client_agent_business_rules.md) — ownership / aprovacao.
3. [api/api_rest_bridge.md](api/api_rest_bridge.md) — REST + bridge legado `agents:*`.
4. [socket/socket_relay_protocol.md](socket/socket_relay_protocol.md) — relay `relay:*`.
5. [configuration.md](configuration.md) + [`src/shared/config/env.ts`](../src/shared/config/env.ts) — defaults.

HTTP vivo: Swagger UI em `GET /docs/`. Com `SWAGGER_ENABLED=true`, `GET /docs.json` e `GET /openapi.json` entregam o mesmo documento OpenAPI. Prefixo canonico `/api/v1`
(aliases `/auth/*`). Metrics: `/metrics` e `/api/v1/metrics` (JWT `role=admin`).

O contrato conferido no hub é gerado do mesmo OpenAPI em
`contracts/plug-mcp-rest-v2.json`. O baseline
`contracts/plug-mcp-rest-v2.compatibility.json` registra operações, status,
campos de resposta e superfície pública de request (obrigatoriedade, tipo,
enum e limites). O artefato `contracts/plug-mcp-rest-v1.json` permanece como o
contrato 1.15.0 anterior. Remoção ou estreitamento exige novo major e atualização
explícita do baseline. Rode
`npm run contract:generate` após alterar validators/rotas, `npm run contract:check`
na CI para detectar drift, remoções, estreitamentos e campos ainda não rastreados, e
`PLUG_MCP_CONTRACT_VERSION=2.N.0 npm run contract:baseline` depois de toda alteração pública aditiva (com minor maior). Uma
mudança incompatível exige também major novo, `--accept-breaking` e um
artefato paralelo `plug-mcp-rest-vN.json`; não reescreva o major anterior.

A revisão **2.1.0** inclui os campos da ponte I/O já publicados pelo runtime
e pelo OpenAPI. Ela é aditiva ao contrato 2.0.0; o perfil OpenRPC do agente
continua 2.11.2 e a capacidade `agentActions.io` continua na versão 1.

## Por assunto

### Produto e regras

- [Revisões, correções e evidências](../README.md#revisões-correções-e-evidências) — aplicação das rules, testes e registro de resultados.
- [PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md)
- [api/client_agent_business_rules.md](api/client_agent_business_rules.md)
- [api/user_status.md](api/user_status.md)

### Transporte e integracao

- [Reconciliação de versões do perfil do agente](runbooks/agent_profile_reconciliation.md)
- [api/api_rest_bridge.md](api/api_rest_bridge.md)
- [socket/socket_relay_protocol.md](socket/socket_relay_protocol.md)
- [socket/socket_client_sdk.md](socket/socket_client_sdk.md)
- [Fluxo REST completo de I/O fiel](api/api_rest_bridge.md#fluxo-rest-completo-de-io-fiel) — autenticação, input, output, erros e reconexão.
- [Integração I/O com o agente](plug_agente/remote_action_io_specification.md) — contrato e clientes de referência.
- [Exemplos JSON-RPC de I/O](plug_agente/remote_action_io_examples.md) — exemplos validados, independentes do envelope HTTP.
- [Colmeia PWA e Web Push](pwa.md)

### Operacao

- [configuration.md](configuration.md)
- [limits/limites_acesso_e_quotas.md](limits/limites_acesso_e_quotas.md) — quotas e 429/503 (fonte de numeros para integradores)
- [infrastructure/nginx_production.md](infrastructure/nginx_production.md)
- [performance/performance_hub_agent.md](performance/performance_hub_agent.md)
- [performance/P5_future_gates.md](performance/P5_future_gates.md) — gates antes de brotli / escala
- [observability/observability.md](observability/observability.md)
- [performance/load_testing.md](performance/load_testing.md)
- [performance/e2e_benchmark_hub_agent.md](performance/e2e_benchmark_hub_agent.md)

### Redis

- [src/infrastructure/redis/README.md](../src/infrastructure/redis/README.md) — mapa dos modulos + factories
- [infrastructure/redis_security.md](infrastructure/redis_security.md)
- [infrastructure/redis_streams_agent_backlog.md](infrastructure/redis_streams_agent_backlog.md)
- Grafana: [redis_dashboard.json](grafana/redis_dashboard.json),
  [relay_batch_dashboard.json](grafana/relay_batch_dashboard.json),
  [bridge_latency_trace_minimal.json](grafana/bridge_latency_trace_minimal.json)
- Alertas: [redis.yml](observability/alerts/redis.yml),
  [rate_limits.yml](observability/alerts/rate_limits.yml)
- [spikes/_README.md](spikes/_README.md)
- ADRs Redis: `0001`–`0007`; presenca [0010-agent-hub-presence-redis.md](adrs/0010-agent-hub-presence-redis.md)

### ADRs de protocolo (relay / agente)

- [0008-relay-batch-protocol.md](adrs/0008-relay-batch-protocol.md)
- [0009-client-request-id-echo.md](adrs/0009-client-request-id-echo.md)
- [0011-health-piggyback.md](adrs/0011-health-piggyback.md)
- [0012-agent-phase-timings.md](adrs/0012-agent-phase-timings.md)

### Roadmap e estudos

- [studies/scaling_and_roadmap.md](studies/scaling_and_roadmap.md)
- [studies/relay_fastpath_study.md](studies/relay_fastpath_study.md) (historico)
- [studies/db_partitioning_study.md](studies/db_partitioning_study.md)
- [studies/brotli_payload_frame_study.md](studies/brotli_payload_frame_study.md) (proposta; gates em P5)

### plug_agente (coordenacao cross-repo)

- [plug_agente/README.md](plug_agente/README.md) — integração, sincronização e histórico de entregas.

### Runbooks

- [runbooks/redis_cluster_migration.md](runbooks/redis_cluster_migration.md)
- [runbooks/socket_perf_investigation.md](runbooks/socket_perf_investigation.md)
- [runbooks/payload_signing_key_rotation_runbook.md](runbooks/payload_signing_key_rotation_runbook.md)

### Decisões de publicação e segurança

- [Dispensas autorizadas de validação](decisions/2026-10-24-manual-release-validation-waiver.md).
- [Correção de dependências e evidências de segurança](decisions/2026-10-24-production-dependency-security.md).
- [Publicação restrita do servidor em 24/10/2026](decisions/2026-10-24-server-only-dependency-release.md) — autorização, execução e recuperação; não libera persona-v2.
- [CHANGELOG.md](../CHANGELOG.md) — histórico de alterações.

### Planos históricos

- [Revisão da comunicação Socket.IO de 27/09/2026](archive/plano_revisao_comunicacao_socket_agentes.md) — achados e desenho originais; não é uma lista atual de pendências.
- [Aceitação nativa de 15/10/2026](archive/native_acceptance_2026-10-15.md) — evidências datadas de ODBC, recuperação e bootstrap Windows.
- [Candidata anterior de comunicação](archive/communication_candidate_validation.md) — resultados das revisions f39752f/55da4490, sem representar os testes atuais.

## Manutencao

- As regras autoritativas estão em [`.cursor/rules`](../.cursor/rules/governance.mdc), com entrada por [AGENTS.md](../AGENTS.md).
- Mantenha este indice apenas como navegacao: o contrato detalhado pertence
  aos documentos canonicos indicados em cada secao.
- `src/shared/config/env.ts` e o `.env` ativo prevalecem sobre valores de
  exemplo em Markdown.
- ADRs, estudos e spikes registram decisoes e hipoteses historicas; nao devem
  duplicar contratos ou instrucoes operacionais atuais.
- Antes de criar uma página, procure o documento responsável pelo assunto neste
  índice. Acrescente exemplos ao guia correspondente e use links nos resumos;
  não replique tabelas de contrato, limites ou listas de pendências nos índices.
- Preserve decisões e evidências datadas em `decisions/`, `adrs/` ou `archive/`.
  Ao mover conteúdo, atualize links e mantenha uma indicação no local de origem.
