# Documentação do plug_server

Para mudar código, comece pelas [regras](../AGENTS.md) e busque uma linha no
[índice de implementações](implementacoes.md). Para integrar ou operar o hub,
escolha o guia abaixo. Consulte decisões e estudos só para recuperar o histórico.

## Por onde começar

- [Executar localmente](../README.md#executar-localmente), [configurar o ambiente](configuration.md) ou [atualizar o Node](configuration.md#atualizar-o-node-do-servidor).
- [Entender os canais](PROJECT_OVERVIEW.md#canais-de-comunicação) e [integrar o agente](plug_agente/README.md).
- [Aprovar ou revogar acesso](api/client_agent_business_rules.md) e [verificar o estado da conta](api/user_status.md).
- [Enviar comandos REST](api/api_rest_bridge.md) ou [usar Socket.IO](socket/socket_client_sdk.md) com o [protocolo relay](socket/socket_relay_protocol.md).
- [Revisar uma alteração](../README.md#revisões-correções-e-evidências) e [conferir a cobertura da CI](performance/performance_hub_agent.md#cobertura-da-ci-para-mudanças-de-node).

## Integrações

- [Datasets de leitura para Power BI, Excel, API externa e servidores MCP](integrations/datasets.md) · [Plano, evidências e homologação pendente](integrations/plano_datasets.md).
- [Ações remotas por REST](api/api_rest_bridge.md#fluxo-rest-completo-de-io-fiel) — autenticação, entrada, saída, erros e retomada.
- [Contrato de I/O](plug_agente/remote_action_io_specification.md) e [exemplos JSON-RPC](plug_agente/remote_action_io_examples.md).
- [Operações SQL persona-v2](api/api_rest_bridge.md#persona-v2-sql-operation-contract-in-progress) — negociação, resultados incertos e reconciliação.
- [Colmeia PWA e Web Push](pwa.md).

### MCP e gestão

- [Contrato de execução](api/api_rest_bridge.md#contrato-versionado-do-plug_mcp) e [projeção de gestão](api/management_mcp.md) têm versões e verificações independentes.
- [Concessões HTTP opcionais](api/management_grants.md) e [decisões por rodada](api/management_mcp.md#decisões-por-rodada).
- [Instalação F10](gestao-f10.md), [testes Q01](gestao-q01-harness.md), [hub isolado I02](api/gestao-i02-isolated.md) e [limites da cobertura I03](gestao-i03.md).

## Operação

- [Migrações em bases existentes](api/management_migrations.md) e [troca de versão no proxy](infrastructure/nginx_production.md#troca-de-versão-sem-parar-o-proxy).
- [Auditoria Socket](observability/observability.md#recuperação-da-auditoria-socket), [alertas da fila](observability/alerts/socket_audit.yml) e [cenários do promtool](observability/alerts/socket_audit.test.yml).
- [Limites e quotas](limits/limites_acesso_e_quotas.md) — diagnóstico de respostas 429 e 503.
- [Nginx em produção](infrastructure/nginx_production.md) — proxy, Socket.IO e Swagger.
- [Observabilidade](observability/observability.md) — métricas, traces e alertas.
- [Desempenho do hub e do agente](performance/performance_hub_agent.md), [testes de carga](performance/load_testing.md) e [benchmark ponta a ponta](performance/e2e_benchmark_hub_agent.md).
- [Critérios para compressão e escala](performance/P5_future_gates.md).

### Procedimentos operacionais

- [Recuperar o agentId e verificar a exclusão do cadastro provisório](runbooks/agent_installation_recovery.md).
- [Reconciliar versões do perfil do agente](runbooks/agent_profile_reconciliation.md).
- [Avaliar a compatibilidade com Redis Cluster](runbooks/redis_cluster_migration.md).
- [Investigar desempenho do Socket.IO](runbooks/socket_perf_investigation.md).
- [Rotacionar chaves de assinatura](runbooks/payload_signing_key_rotation_runbook.md).

### Redis

- [Módulos e criação de clientes Redis](../src/infrastructure/redis/README.md).
- [Segurança](infrastructure/redis_security.md) e [fila de eventos do agente](infrastructure/redis_streams_agent_backlog.md).
- Grafana: [redis_dashboard.json](grafana/redis_dashboard.json),
  [relay_batch_dashboard.json](grafana/relay_batch_dashboard.json),
  [bridge_latency_trace_minimal.json](grafana/bridge_latency_trace_minimal.json)
- Alertas: [redis.yml](observability/alerts/redis.yml),
  [rate_limits.yml](observability/alerts/rate_limits.yml)
- [Experimentos](spikes/_README.md) e [decisões de arquitetura](adrs/) — ADRs 0001 a 0007 e [presença do agente](adrs/0010-agent-hub-presence-redis.md).

## Arquitetura e histórico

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

### Decisões de publicação e segurança

- [Dispensas autorizadas de validação](decisions/2026-10-24-manual-release-validation-waiver.md).
- [Correção de dependências e evidências de segurança](decisions/2026-10-24-production-dependency-security.md).
- [Publicação restrita do servidor em 24/10/2026](decisions/2026-10-24-server-only-dependency-release.md) — autorização, execução e recuperação; não libera persona-v2.
- [CHANGELOG.md](../CHANGELOG.md) — histórico de alterações.

### Planos históricos

- [Revisão da comunicação Socket.IO de 27/09/2026](archive/plano_revisao_comunicacao_socket_agentes.md) — achados e desenho originais; não é uma lista atual de pendências.
- [Aceitação nativa de 15/10/2026](archive/native_acceptance_2026-10-15.md) — evidências datadas de ODBC, recuperação e bootstrap Windows.
- [Candidata anterior de comunicação](archive/communication_candidate_validation.md) — resultados das revisões f39752f/55da4490, sem representar os testes atuais.

## Manutenção

- Atualize o [índice de implementações](implementacoes.md) se o guia, o código ou o teste de entrada mudar. Use palavras que aparecem no chamado, no log ou no código.
- Mantenha contratos e instruções nos guias de referência. Estudos, experimentos e decisões registram o contexto da época.
- Confira os valores padrão em [env.ts](../src/shared/config/env.ts) e os valores configurados na instância.
- Antes de criar uma página, procure o documento responsável pelo assunto neste
  índice. Acrescente exemplos ao guia correspondente e use links nos resumos;
  não replique tabelas de contrato, limites ou listas de pendências nos índices.
- Preserve decisões e evidências datadas em `decisions/`, `adrs/` ou `archive/`.
  Ao mover conteúdo, atualize links e mantenha uma indicação no local de origem.
