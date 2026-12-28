# Observabilidade

- **Serviço** — [health e métricas](#endpoints), [limites e quotas](../limits/limites_acesso_e_quotas.md) e [alertas de taxa](alerts/rate_limits.yml).
- **Auditoria** — [falha do banco](#recuperação-da-auditoria-socket), [fila em disco](#fila-persistente-opcional), [capacidade](#capacidade-por-réplica) e [resposta a alertas](#monitoramento-e-resposta).
- **Latência** — [traces da ponte](#tabela-postgresql-bridge_latency_traces-latencia-por-fase), [sinais do relay](#sinais-uteis-do-relay) e [medições](../performance/load_testing.md#evidência-de-uma-melhoria).

## Normalização e lifecycle da comunicação

`plug_sql_chunk_normalization_{frames,received_bytes,normalized_bytes,failures}_total`
mede chunks transformados, bytes de payload recebidos (comprimidos quando
aplicável), bytes JSON normalizados e falhas de expansão. Não usa IDs como
labels nem registra conteúdo. Compare os bytes normalizados com os limites
REST/relay; `rows: []` no fio não significa ausência de linhas colunares.

Preparação consumer e refresh REST expõem agregados de ativos, aguardando e
espera nas estruturas existentes. No agente, diagnósticos internos incluem
workers/portas, jobs ativos/aguardando/falhos/cancelados, espera acumulada,
expirações/timers, pico da fila e preparação de heartbeat. Não são campos
novos em eventos ou snapshots públicos. Após shutdown/disconnect/TTL, exija
cardinalidade zero dos recursos encerrados; respostas antigas não restauram
crédito, presença ou liveness de outra sessão.

## Endpoints

As rotas `GET /metrics` e `GET /api/v1/metrics` entregam o mesmo texto
Prometheus. Ambas exigem uma conta ativa com JWT de administrador.
O caminho versionado também passa pelo limite global da API.
Para sondar o serviço, use `/api/v1/health/live`, `/api/v1/health/ready`
e `/api/v1/health/redis` conforme o componente investigado.

> **Nota — `Retry-After` derivado do agente.** Erros JSON-RPC `-32013` com
> `error.data.retry_after_ms` ou `error.data.reset_at` (notavelmente
> `client_token.getPolicy` (introduzido no perfil 2.7) sao propagados pelo `POST /api/v1/agents/commands`
> como header HTTP `Retry-After`. Nao gera contador Prometheus dedicado; o
> sinal de volume continua em `plug_socket_relay_rate_limit_*` e nas series
> de erros do agente. Detalhes: `docs/api/api_rest_bridge.md`.

## Comeco rapido

Se fores olhar so o minimo:

1. valida `GET /metrics`
2. acompanha throughput/falhas do bridge REST
3. acompanha backlog/p95 da fila relay outbound
4. acompanha bloqueios/rate limits e falhas de auditoria

## Metricas uteis (exemplos PromQL)

Ajuste nomes ao scrape target do teu Prometheus. Exemplos genericos:

```promql
# Taxa de pedidos REST ao bridge de agentes (counter real: plug_rest_bridge_requests_total)
# Nota: estes contadores incrementam no handler HTTP depois de auth + rate limits da rota;
# rejeições 401/429 antes do handler não entram aqui (usar plug_rest_http_rate_limit_* quando aplicável).
rate(plug_rest_bridge_requests_total[5m])

# Sucesso vs falha (cada pedido incrementa `requests_total` uma vez)
rate(plug_rest_bridge_requests_success_total[5m])
rate(plug_rest_bridge_requests_failed_total[5m])

# Fracao de sucesso (~1.0 se estavel); `clamp_min` evita divisao por zero no arranque
rate(plug_rest_bridge_requests_success_total[5m])
  / clamp_min(rate(plug_rest_bridge_requests_total[5m]), 0.001)

# Pub/sub `client:custom.*` via Socket: novas emissoes apos `socket:event.publish` (exclui replay idempotente)
rate(plug_socket_custom_event_publish_via_socket_total[5m])

# Fracao de replays idempotent sobre aceites (REST + Socket)
rate(plug_socket_custom_event_publish_idempotent_replay_total[5m])
  / clamp_min(rate(plug_socket_custom_event_publish_accepted_total[5m]), 0.001)

# Nota: `plug_socket_custom_event_publish_via_socket_total` sobe apenas em publicacoes Socket que levam a uma **nova** emissao ao sink (nao conta `idempotentReplay: true`). `plug_socket_custom_event_publish_accepted_total` inclui REST e Socket apos emissao bem-sucedida. `plug_socket_custom_event_publish_rejected_total` incrementa **uma vez** por falha de `executeClientSocketEventPublish` (REST ou Socket) e tambem em falhas pre-`execute` no Socket (validacao, `403`, etc.); o teto de serializacao de idempotencia incrementa `plug_socket_custom_event_publish_idempotency_serialization_cap_rejected_total` **e** `publish_rejected_total`.

# Redis adapter activo, mas a contagem distribuida falhou e o hub emitiu mesmo assim (best-effort)
rate(plug_socket_custom_event_publish_distributed_recipient_count_failed_total[5m])
rate(plug_socket_custom_event_publish_recipient_count_best_effort_total[5m])
rate(plug_socket_custom_event_publish_recipient_cap_unverified_total[5m])

# Gauge: chaves distintas com cadeia de serializacao de idempotencia ainda activa neste processo (ver `REST_SOCKET_EVENT_IDEMPOTENCY_SERIALIZATION_MAX_KEYS`)
plug_socket_custom_event_publish_idempotency_serialization_tracked_keys

# Rejeicoes por teto de chaves distintas em serializacao (`503` ao publicar com nova chave quando o mapa esta cheio)
rate(plug_socket_custom_event_publish_idempotency_serialization_cap_rejected_total[5m])
# Nota: esse `503` inclui `details.retry_after_ms` = `REST_SOCKET_EVENT_FANOUT_RETRY_AFTER_MS`; no REST o hub pode tambem definir o header `Retry-After`.

# Aprovacao de acesso client-agent: joins em tempo real na room `consumer:client-agent:*` (por processo; ver docs de escala)
rate(plug_socket_consumer_client_agent_room_grant_attempts_total[5m])
rate(plug_socket_consumer_client_agent_room_grant_join_failures_total[5m])
rate(plug_socket_consumer_client_agent_room_grant_fetch_failures_total[5m])

# Reconciliacao periodica dessas rooms (repara drift apos falha de join/leave ou churn entre replicas)
rate(plug_socket_consumer_client_agent_room_reconcile_runs_total[5m])
rate(plug_socket_consumer_client_agent_room_reconcile_rooms_joined_total[5m])
rate(plug_socket_consumer_client_agent_room_reconcile_rooms_left_total[5m])
rate(plug_socket_consumer_client_agent_room_reconcile_failures_total[5m])
rate(plug_socket_consumer_client_agent_room_reconcile_clients_deferred_total[5m])
rate(plug_socket_consumer_client_agent_room_reconcile_ticks_skipped_total[5m])
plug_socket_consumer_client_agent_room_reconcile_in_flight

# Bootstrap assíncrono das rooms derivadas após `connection:ready`
rate(plug_socket_consumer_client_agent_room_bootstrap_started_total[5m])
rate(plug_socket_consumer_client_agent_room_bootstrap_completed_total[5m])
rate(plug_socket_consumer_client_agent_room_bootstrap_failed_total[5m])
plug_socket_consumer_client_agent_room_bootstrap_pending
plug_socket_consumer_client_agent_room_bootstrap_duration_avg_ms

# Subscricoes custom: 403 (principal nao-Client) vs outras rejeicoes
rate(plug_socket_custom_event_subscription_forbidden_total[5m])
rate(plug_socket_custom_event_subscription_rejected_total[5m])

# Pulls internos ao materializar stream SQL via REST
rate(plug_rest_sql_stream_materialize_pulls_total[5m])
rate(plug_rest_sql_stream_materialize_completed_total[5m])
rate(plug_rest_sql_stream_materialize_rows_merged_sum[5m])

# Bridge por metodo RPC e canal
sum by (channel, method, outcome) (rate(plug_bridge_rpc_method_requests_total[5m]))
avg by (channel, method, outcome) (plug_bridge_rpc_method_latency_p95_ms)
histogram_quantile(0.95, sum by (le, channel, method, outcome) (rate(plug_bridge_rpc_method_latency_bucket[5m])))
sum by (channel, method, outcome) (rate(plug_bridge_rpc_method_latency_count[5m]))

# Cortes por orçamento na materialização REST (streams grandes → preferir Socket)
rate(plug_rest_sql_stream_materialize_row_limit_exceeded_total[5m])
rate(plug_rest_sql_stream_materialize_chunk_limit_exceeded_total[5m])

# Gauge: materializações REST ainda sem rpc:complete
plug_rest_sql_stream_materialize_streams_in_flight

# Rejeições REST antes do dispatch (motivo separado; legado = soma dos três)
rate(plug_socket_relay_rest_global_pending_cap_rejected_total[5m])
rate(plug_socket_relay_rest_agent_queue_full_rejected_total[5m])
rate(plug_socket_relay_rest_agent_queue_wait_timeout_rejected_total[5m])
rate(plug_socket_relay_rest_pending_rejected_total[5m])

# Rate limiting relay por identidade (scope=user|anon)
rate(plug_socket_relay_rate_limit_conversation_start_rejected_total[5m])
rate(plug_socket_relay_rate_limit_request_rejected_total[5m])
rate(plug_socket_relay_rate_limit_stream_pull_credits_rejected_total[5m])
sum by (scope) (plug_socket_relay_rate_limit_stream_pull_credits_granted_total)

# Fila por agente no bridge REST (agregado, baixa cardinalidade)
plug_socket_relay_rest_dispatch_inflight_total
plug_socket_relay_rest_dispatch_queued_waiters_total
plug_socket_relay_rest_dispatch_agents_with_queue
plug_socket_relay_rest_dispatch_max_queue_depth

# HTTP Express: rate limit antes do parse JSON em `/api/v1` + limite da rota `/agents/commands`
rate(plug_rest_http_rate_limit_global_rejected_total[5m])
rate(plug_rest_http_rate_limit_agents_commands_user_rejected_total[5m])
rate(plug_rest_http_rate_limit_agents_commands_ip_rejected_total[5m])
rate(plug_rest_http_rate_limit_agents_self_profile_rejected_total[5m])
rate(plug_rest_http_rate_limit_client_thumbnail_rejected_total[5m])
rate(plug_rest_http_rate_limit_client_password_recovery_request_rejected_total[5m])

# Redis opcional dos rate limits HTTP (estado partilhado entre replicas)
plug_rest_http_rate_limit_redis_url_configured
plug_rest_http_rate_limit_redis_store_active
rate(plug_rest_http_rate_limit_redis_connection_events_total[5m])
rate(plug_rest_http_rate_limit_redis_fallback_events_total[5m])
rate(plug_rest_http_rate_limit_redis_runtime_command_errors_total[5m])
plug_rest_http_rate_limit_redis_circuit_open
rate(plug_rest_http_rate_limit_redis_circuit_opened_total[5m])

# Redis opcional dos rate limits Socket
plug_socket_rate_limit_redis_url_configured
plug_socket_rate_limit_redis_store_active
plug_socket_rate_limit_redis_circuit_open
rate(plug_socket_rate_limit_redis_fallback_events_total[5m])
rate(plug_socket_rate_limit_redis_runtime_command_errors_total[5m])

# Socket.IO Redis adapter (rooms/pubsub entre replicas)
plug_socket_io_redis_adapter_url_configured
plug_socket_io_redis_adapter_active
plug_socket_io_redis_adapter_attached_servers_total
rate(plug_socket_io_redis_adapter_connection_events_total[5m])
rate(plug_socket_io_redis_adapter_fallback_events_total[5m])
rate(plug_socket_io_redis_adapter_runtime_errors_total[5m])

# Retries de transacoes Prisma (serializacao/deadlock) em caminhos criticos
rate(plug_prisma_transaction_retry_attempts_total[5m])
rate(plug_prisma_transaction_retries_exhausted_total[5m])
rate(plug_prisma_transaction_retry_attempts_total{operation="client_registration_decision"}[5m])
rate(plug_prisma_transaction_retry_attempts_total{operation="user_registration_decision"}[5m])

# Redis opcional da idempotencia de `client:custom.*`
plug_socket_custom_event_idempotency_redis_url_configured
plug_socket_custom_event_idempotency_redis_store_active
rate(plug_socket_custom_event_idempotency_redis_connection_events_total[5m])
rate(plug_socket_custom_event_idempotency_redis_fallback_events_total[5m])
rate(plug_socket_custom_event_idempotency_redis_command_errors_total[5m])
rate(plug_socket_custom_event_idempotency_redis_replay_hits_total[5m])
rate(plug_socket_custom_event_idempotency_redis_conflicts_total[5m])
rate(plug_socket_custom_event_idempotency_redis_locks_acquired_total[5m])
rate(plug_socket_custom_event_idempotency_redis_lock_contention_total[5m])
rate(plug_socket_custom_event_idempotency_redis_lock_wait_timeouts_total[5m])
rate(plug_socket_custom_event_idempotency_redis_writes_total[5m])
rate(plug_socket_custom_event_idempotency_redis_lock_extensions_total[5m])

# Per-command latency histograms (ms) — alerte em p95 alto antes do circuit breaker abrir
histogram_quantile(0.95, sum by (le, op) (rate(plug_socket_rate_limit_redis_command_duration_ms_bucket[5m])))
histogram_quantile(0.95, sum by (le) (rate(plug_rest_http_rate_limit_redis_command_duration_ms_bucket[5m])))
histogram_quantile(0.95, sum by (le, op) (rate(plug_socket_custom_event_idempotency_redis_command_duration_ms_bucket[5m])))
histogram_quantile(0.95, sum by (le) (rate(plug_socket_io_redis_adapter_connect_duration_ms_bucket[5m])))

# Tracked keys (cardinality aproximada) do rate-limit Socket
plug_socket_rate_limit_redis_tracked_keys_window_size
rate(plug_socket_rate_limit_redis_tracked_keys_seen_total[5m])

# Redis Streams opcional para entrega at-least-once de `client:custom.*` cross-replica
plug_agent_event_stream_url_configured
plug_agent_event_stream_active
rate(plug_agent_event_stream_appends_total[5m])
rate(plug_agent_event_stream_backlog_reads_total[5m])
rate(plug_agent_event_stream_backlog_entries_delivered_total[5m])
rate(plug_agent_event_stream_acks_total[5m])
rate(plug_agent_event_stream_dropped_total[5m])
rate(plug_agent_event_stream_fallback_events_total[5m])
histogram_quantile(0.95, sum by (le, op) (rate(plug_agent_event_stream_command_duration_ms_bucket[5m])))

# Pipeline de fan-out (`MULTI/EXEC`) — uma round-trip independentemente do nro de recipients
rate(plug_agent_event_stream_batch_appends_total[5m])
rate(plug_agent_event_stream_batch_partial_failures_total[5m])
# Distribuicao do tamanho dos batches (sustained shift para a direita = rooms maiores)
histogram_quantile(0.95, sum by (le) (rate(plug_agent_event_stream_batch_size_bucket[5m])))
# Razao de falhas parciais por batch — alerte > 5% (XADD individual rejeitado dentro de EXEC bem-sucedido)
rate(plug_agent_event_stream_batch_partial_failures_total[5m])
  / clamp_min(rate(plug_agent_event_stream_batch_appends_total[5m]), 0.001)

# Rate-limit Socket: rollback atomico via Lua `consume_or_rollback` (1 RTT em vez de 2 no deny path)
rate(plug_socket_rate_limit_consume_atomic_rollbacks_total[5m])
# Compare contra rejected_total: deve seguir junto, com `atomic_rollbacks_total <= rejected_total`
rate(plug_socket_rate_limit_redis_rejected_total[5m])

# Boundary-burst telemetry (Sprint 11) + atomic rollback (Sprint P2): mantenha as 3 series juntas
rate(plug_socket_rate_limit_window_resets_total[5m])
rate(plug_socket_rate_limit_window_saturations_total[5m])
rate(plug_socket_rate_limit_consume_atomic_rollbacks_total[5m])

# Dedupe de `fetchSockets()` no publish (cluster-wide RPC reusada entre count + principal-id resolution)
rate(plug_socket_custom_event_publish_fetch_sockets_dedupes_total[5m])

# Relay: pedidos aceites vs rejeitados por rate-limit
rate(plug_socket_relay_rate_limit_request_allowed_total[5m])
rate(plug_socket_relay_rate_limit_request_rejected_total[5m])

# Fila por agente no relay Socket
plug_socket_relay_dispatch_inflight_total
plug_socket_relay_dispatch_total_queued_waiters
rate(plug_socket_relay_dispatch_queue_full_rejected_total[5m])
rate(plug_socket_relay_dispatch_queue_wait_timeout_rejected_total[5m])

# Fila hub→consumer relay (gzip async serializado por requestId): taxa de jobs e falhas
rate(plug_socket_relay_outbound_queue_jobs_finished_total[5m])
rate(plug_socket_relay_outbound_queue_jobs_failed_total[5m])
rate(plug_socket_relay_outbound_job_failure_notified_total[5m])
rate(plug_socket_relay_late_response_after_timeout_total[5m])
rate(plug_agent_parallel_batch_dispatch_negotiated_total[5m])

# Streams relay abertos sem rpc:complete ou com vida longa demais
rate(plug_socket_relay_stream_idle_timeouts_total[5m])
rate(plug_socket_relay_stream_lifetime_timeouts_total[5m])
rate(plug_socket_relay_stream_dispatch_slots_released_on_open_total[5m])

# Conversas relay expiradas por idle (sweep SOCKET_RELAY_CONVERSATION_IDLE_TIMEOUT_MS)
rate(plug_socket_relay_conversations_expired_total[5m])

# Custos do hot path relay (média por fase)
plug_socket_relay_overload_check_avg_ms
plug_socket_relay_frame_decode_avg_ms
plug_socket_relay_command_validate_avg_ms
plug_socket_relay_bridge_encode_avg_ms
plug_socket_relay_chunk_forward_jobs_avg_ms
plug_socket_relay_buffer_drain_avg_ms

# Gauge: `requestId` com cadeia de emit ainda nao drenada (0 em repouso)
plug_socket_relay_outbound_queue_inflight_request_ids

# Socket legado agents:command (mesma janela/max que REST por utilizador; contador separado)
rate(plug_socket_agents_command_rate_limit_allowed_total[5m])
rate(plug_socket_agents_command_rate_limit_rejected_total[5m])

# Sessao exclusiva por agente no namespace /agents (registo vs segundo agent:register)
rate(plug_agent_session_rejected_active_total[5m])
rate(plug_agent_session_takeover_disconnect_total[5m])
rate(plug_agent_session_register_rate_limited_total[5m])

# Idle enforcement: sweeps desligam sockets /agents registados ou /consumers ligados inactivos
rate(plug_agent_idle_timeout_disconnect_total[5m])
rate(plug_consumer_idle_timeout_disconnect_total[5m])

# Engine.IO e erros de namespace (handshake, adapter Redis, socket individual)
sum by (code) (rate(plug_socket_engine_connection_errors_total[5m]))
sum by (namespace) (rate(plug_socket_namespace_adapter_errors_total[5m]))
sum by (namespace) (rate(plug_socket_namespace_socket_errors_total[5m]))

# Perfil/capacidade dos agentes e respostas de `agent.getHealth`
rate(plug_socket_agents_capability_profiles_total[5m])
rate(plug_socket_agents_capability_agent_get_health_capable_total[5m])
rate(plug_socket_agents_ready_legacy_payload_total[5m])
rate(plug_socket_agents_ready_invalid_partial_payload_total[5m])
rate(plug_socket_agents_health_responses_total[5m])
rate(plug_socket_agents_health_errors_total[5m])
plug_socket_agents_health_last_healthy
plug_socket_agents_health_last_degraded
plug_socket_agents_health_last_sql_queue_current_size
plug_socket_agents_health_last_sql_queue_max_size
plug_socket_agents_health_last_active_workers
plug_socket_agents_health_last_max_workers
plug_socket_agents_health_last_sql_queue_rejections
plug_socket_agents_health_last_sql_queue_timeouts
plug_socket_agents_health_last_sql_queue_avg_wait_time_ms
plug_socket_agents_health_last_query_count
plug_socket_agents_health_last_query_errors
plug_socket_agents_health_last_query_success_rate
plug_socket_agents_health_last_avg_latency_ms
plug_socket_agents_health_last_p95_latency_ms
plug_socket_agents_health_last_p99_latency_ms
# Ex.: ratio de conflitos de sessao — comparar com taxa de registos bem-sucedidos noutro painel
# (SLI sugerida: pico de session_active apos restauro de backup em varios PCs)

# Contas bloqueadas (login/refresh/socket negados por status; sem PII nos labels)
rate(plug_auth_login_blocked_total[5m])
rate(plug_auth_refresh_blocked_total[5m])
rate(plug_auth_socket_blocked_total[5m])

# Alteracoes de estado por admin (bloquear/desbloquear via PATCH /api/v1/admin/users/:id/status)
rate(plug_admin_user_status_set_total[5m])

# Rate limit no PATCH de estado (por admin)
rate(plug_rest_http_rate_limit_admin_user_status_rejected_total[5m])

# Alertas (exemplos): muitas tentativas de login bloqueadas (possivel abuso ou lista de contas)
rate(plug_auth_login_blocked_total[5m]) > 0.5

# Escritas versionadas de perfil de agente (HTTP / socket / pull sync) e broadcast para clientes
rate(plug_agent_profile_writes_committed_total[5m])
rate(plug_agent_profile_writes_idempotent_total[5m])
rate(plug_agent_profile_writes_conflict_total[5m])
rate(plug_agent_profile_writes_pull_sync_version_content_conflict_total[5m])
rate(plug_agent_profile_writes_skipped_stale_remote_version_total[5m])
rate(plug_agent_profile_writes_skipped_missing_timestamp_total[5m])
rate(plug_agent_profile_writes_skipped_stale_timestamp_total[5m])
rate(plug_agent_profile_writes_legacy_no_expected_version_total[5m])
rate(plug_agent_profile_broadcast_emitted_total[5m])
rate(plug_agent_profile_broadcast_failed_total[5m])

# Manutencao de dados Agent
rate(plug_agent_profile_maintenance_prune_runs_total[5m])
rate(plug_agent_profile_maintenance_revisions_deleted_total[5m])
rate(plug_agent_profile_maintenance_idempotency_deleted_total[5m])
rate(plug_agent_profile_maintenance_prune_failed_total[5m])
rate(plug_client_agent_access_expiry_runs_total[5m])
rate(plug_client_agent_access_requests_expired_total[5m])
rate(plug_client_agent_access_expired_tokens_deleted_total[5m])
rate(plug_client_agent_access_expiry_failed_total[5m])

# Client — GET /api/v1/client/me/agents (listagem e detalhe)
rate(plug_client_me_agents_list_responses_total[5m])
rate(plug_client_me_agents_list_hub_connected_true_total[5m])
rate(plug_client_me_agents_detail_responses_total[5m])
rate(plug_client_me_agents_detail_hub_connected_true_total[5m])

# Client — POST /api/v1/client/me/agents (agregados por pedido HTTP)
rate(plug_client_agent_access_request_post_requested_total[5m])
rate(plug_client_agent_access_request_post_new_total[5m])
rate(plug_client_agent_access_request_post_reopened_total[5m])
rate(plug_client_agent_access_request_post_debounced_total[5m])
rate(plug_client_agent_access_request_post_already_approved_total[5m])
rate(plug_rest_http_rate_limit_client_me_agents_post_rejected_total[5m])
rate(plug_rest_http_rate_limit_client_me_agent_token_put_rejected_total[5m])
rate(plug_rest_http_rate_limit_me_client_decision_rejected_total[5m])
plug_agent_data_maintenance_pending_operations
```

Regras de transicao e API: `docs/api/user_status.md`.

Use `GET /metrics` num ambiente de desenvolvimento e copie os nomes exatos dos contadores expostos (podem evoluir com o CHANGELOG).

### Leituras novas para este pacote

- `plug_socket_custom_event_publish_distributed_recipient_count_failed_total` > 0 indica falha de `fetchSockets()` no fan-out distribuido; cruze com `..._recipient_count_best_effort_total` para ver quantos publishes seguiram em degradacao controlada.
- `plug_socket_consumer_client_agent_room_bootstrap_pending` e `..._duration_avg_ms` mostram o custo do backfill assíncrono das rooms derivadas depois de `connection:ready`.

- `plug_prisma_transaction_retry_attempts_total` a subir sem erro final indica contenção transitória recuperada por retry.
- `plug_prisma_transaction_retries_exhausted_total` > 0 exige olhar locks, `40001`, `40P01` e tamanho das transações.
- `plug_socket_consumer_client_agent_room_reconcile_rooms_joined_total` / `rooms_left_total` mostram drift real corrigido pelo sweep.
- `plug_socket_io_redis_adapter_attached_servers_total` ajuda a confirmar em testes locais se mais de um hub do mesmo processo anexou o adapter distribuído.
- `plug_agent_idle_timeout_disconnect_total` e `plug_consumer_idle_timeout_disconnect_total` sobem quando sweeps desligam sockets inactivos; picos sustentados podem indicar clientes sem heartbeat/trafego periodico.
- `plug_socket_engine_connection_errors_total{code="unsupported_protocol"}` aponta para clientes com versao Engine.IO incompativel; `bad_request` para handshakes malformados.
- `plug_socket_namespace_adapter_errors_total` correlaciona com falhas do adapter Redis (`SOCKET_IO_REDIS_ADAPTER_URL`); `plug_socket_namespace_socket_errors_total` isola erros por socket ligado.

## Snapshot minimo para tuning hub ↔ agente

Quando fizer tuning no bridge/relay, recolha estes pontos no mesmo intervalo
antes e depois da mudanca:

- `plug_socket_relay_outbound_queue_backlog`
- `plug_socket_relay_outbound_queue_job_duration_p95_ms`
- `plug_socket_relay_bridge_encode_avg_ms`
- `plug_socket_relay_frame_decode_avg_ms`
- `plug_socket_relay_late_response_after_timeout_total` — respostas de agente
  descartadas apos timeout da rota relay
- `plug_socket_relay_emit_discarded_consumer_gone_total` — emissao relay
  descartada quando o consumer desconecta durante unary/stream
- `plug_socket_relay_outbound_queue_overload_rejected_total` — eventos relay /
  `agents:stream_pull` rejeitados por shedding da fila outbound
- `plug_socket_relay_fast_path_forbidden_total` — `fastPath` pedido mas
  bloqueado por `SOCKET_RELAY_FAST_PATH_FORBIDDEN` (kill switch de deploy)
- `plug_socket_relay_outbound_job_failure_notified_total` — falhas no job
  outbound em que um frame de erro sintetico foi emitido ao consumer
- `plug_agent_parallel_batch_dispatch_negotiated_total` — agentes que
  negociaram `parallelBatchDispatch` no `agent:register` (adoção; dispatch no agente)
- `plug_rest_bridge_requests_total` e `plug_rest_bridge_requests_failed_total`
- `plug_socket_relay_rest_global_pending_cap_rejected_total`
- `plug_socket_audit_writes_attempted_total` e `plug_socket_audit_writes_sample_skipped_total`
- `plug_rest_sql_stream_materialize_completed_total`

Isto cobre capacidade, custo de CPU no caminho quente, impacto de auditoria e
degradacao funcional. Para presets de tuning e rollout, ver
`docs/performance/performance_hub_agent.md`.

## Auditoria individual de comandos

O hub registra em `audit_events` um resultado por item JSON-RPC de
`POST /api/v1/agents/commands` e `agents:command`. O prefixo de `event_type`
é `rest:command.` ou `agents:command.`. O sufixo descreve o resultado observado
pelo hub antes da entrega ao cliente.

| Sufixo | Interpretação |
| --- | --- |
| `success` | Resposta RPC bem-sucedida. |
| `rpc_error` | O agente respondeu com erro, inclusive quando o HTTP retorna 200. |
| `invalid`, `limited`, `denied` | Validação, limite ou recusa pelo hub. |
| `offline` | Agente desconectado antes do envio. |
| `unknown`, `aborted`, `failed` | Resultado explicitamente incerto, espera interrompida ou outra falha. Verifique o estado antes de decidir sobre qualquer nova execução. |
| `notification`, `stream` | Notificação aceita ou stream aberto. A conclusão da operação e o recebimento pelo cliente continuam sem confirmação. |

O registro começa após a autenticação e as verificações de conta do canal.
Inclui recusas na validação do comando e nos limites específicos da rota ou
do evento. Falhas anteriores, como JSON HTTP ilegível, bloqueio global,
handshake recusado ou desconexão antes de preparar o evento, podem ficar
fora dessa trilha. Um lote vazio ou acima do limite gera um único registro
de recusa. Em lotes válidos, a correlação usa o ID de cada item, mesmo com
respostas fora de ordem. Cada nova tentativa do cliente tem registro próprio.

- `request_id` prioriza o UUID do comando, inclusive quando atribuído pelo
  hub. Na ausência dele, pode usar o UUID da resposta ou do transporte.
  `trace_id` guarda o UUID HTTP ou, no Socket, o UUID disponível do lote.
  Identificadores livres são omitidos. A chave única do evento é `id`.
- `actor_user_id` identifica o principal autenticado conforme `actor_role`
  (`user` ou `client`). `agent_id` indica o destino solicitado, inclusive
  quando o acesso foi recusado. Só UUIDs são armazenados nesses campos.
- Sem fila persistente, `payload_json` admite apenas `method` do catálogo e
  `rpcCode` inteiro de −32768 a −32000 quando conhecido. Com a fila persistente,
  permanecem canal, resultado e identificadores permitidos. O payload é omitido.
  O hub exclui texto SQL, parâmetros, dados de resposta, mensagens de erro,
  tokens e cabeçalhos livres dessa auditoria.

Para investigar uma chamada, filtre por um UUID de correlação e pela janela
de tempo. A consulta abaixo usa um parâmetro PostgreSQL.

```sql
SELECT created_at, event_type, request_id, trace_id,
       payload_json->>'method' AS method, payload_json->>'rpcCode' AS rpc_code
FROM audit_events
WHERE request_id = $1 AND event_type LIKE '%:command.%'
ORDER BY created_at, id;
```

Os dois canais compartilham a fila e as métricas da auditoria Socket.
Some um evento por item direto ao dimensionar a capacidade. A amostragem
`SOCKET_AUDIT_HIGH_VOLUME_SAMPLE_PERCENT` continua limitada aos eventos de
alto volume do relay. O relay mantém seus pares de pedido e resposta e
os eventos de controle de conversa. A gravação em lote não espera o banco
na chamada. O modo imediato opcional também paga o custo da escrita local.

Em testes com `NODE_ENV=test`, persistência resolvida como `memory` e sem
spool, a auditoria não inicia consultas nem limpeza no PostgreSQL. Para
verificar a persistência, use `CONTAINER_PERSISTENCE_MODE=prisma` e um
banco descartável com as migrações aplicadas. A exceção é exclusiva dos testes.

## Recuperação da auditoria Socket

O aviso `socket_audit_table_missing` indica ausência de `public.audit_events`
na verificação inicial, na gravação individual ou em lote, ou na limpeza.
Já `socket_audit_table_probe_failed` indica que a consulta de disponibilidade
falhou. Confira a conexão, as permissões e as migrações do banco configurado.

Em ambos os casos, o hub aguarda 30 segundos antes de consultar a tabela
novamente. A próxima gravação, descarga de lote ou limpeza após esse prazo
inicia uma única consulta compartilhada entre chamadas concorrentes do processo.
Se a tabela estiver disponível, a auditoria volta a gravar sem reiniciar o hub.

No modo padrão, `plug_socket_audit_writes_skipped_table_missing_total` inclui eventos
descartados durante a indisponibilidade. Esses eventos não são recuperados.
A entrega RPC continua independente da auditoria e nenhum comando é reenviado.

### Fila persistente opcional

Para preservar metadados durante uma interrupção, configure um
`SOCKET_AUDIT_SPOOL_DIR` absoluto em volume local persistente e privado,
fora de diretórios públicos. Use um `HUB_INSTANCE_ID` estável e exclusivo
por processo. Cada instância usa um subdiretório derivado do SHA-256 do ID.
Nunca compartilhe esse ID entre escritores. No Linux a pasta exige modo
0700 e os arquivos são criados com 0600. No Windows restrinja a ACL ao
usuário do serviço. A fila não fornece criptografia própria.

O modo persistente grava apenas tipo de evento conhecido (ou `other`),
UUID do evento, data original, direção, papel reconhecido e identificadores
UUID válidos de usuário, agente, conversa, pedido, stream e trace.
Omite `actorSocketId`, IDs livres, payload, SQL e tokens, inclusive no
PostgreSQL. Com o diretório vazio, a aplicação mantém a gravação original.

Com a gravação imediata desligada, o relay enfileira em memória após a
amostragem, sem esperar disco ou banco.
O gravador usa `SOCKET_AUDIT_BATCH_FLUSH_MS` (200 ms por padrão) e até
`SOCKET_AUDIT_BATCH_MAX` eventos por arquivo (48 por padrão). A gravação
temporária usa flush seguido de renomeação no mesmo volume. Ao iniciar,
o hub também verifica temporários remanescentes. Arquivos inválidos ficam
em quarentena com sufixo `.bad` e contam para o limite. Investigue e preserve
esses arquivos em local protegido antes de retirá-los com a instância parada.

Após falha de consulta ou escrita, o hub tenta novamente após 30 segundos
no próximo ciclo, mesmo sem tráfego. Apenas a inserção em `audit_events`
é repetida. O UUID original e a chave primária evitam duplicação quando a
confirmação se perde. O arquivo válido só é removido após confirmação.

- `plug_socket_audit_queued_events` acompanha a memória. O limite
  `SOCKET_AUDIT_MAX_QUEUE` deve ser positivo (padrão 50.000).
- `plug_socket_audit_spool_files` informa lotes pendentes. O limite
  `SOCKET_AUDIT_SPOOL_MAX_FILES` aceita 1 a 20.000 arquivos (padrão 512).
  Ao esgotar memória ou arquivos, eventos novos podem ser descartados.
  Acompanhe `plug_socket_audit_writes_dropped_overflow_total`.
- Monitore `plug_socket_audit_spool_errors_total` e
  `plug_socket_audit_spool_quarantined` para falhas de disco e arquivos inválidos.

Há risco de perda antes da persistência, inclusive entre ciclos, durante
falhas de disco e em quedas de energia. A janela pode exceder o intervalo
de gravação. Remover o volume ou mudar o ID deixa os lotes antigos inacessíveis.

#### Gravação imediata e reinício

Na parada controlada, o hub grava a fila novamente após fechar os produtores
e antes de desconectar o Prisma. A verificação de encerramento inclui eventos
em memória. Ainda pode haver arquivos aguardando confirmação do banco.

Para reduzir a perda em encerramento abrupto, configure a fila persistente
e ative `SOCKET_AUDIT_SPOOL_IMMEDIATE=true` na réplica de teste. A opção
vem desligada. Cada evento aceito é escrito de forma síncrona em um segmento
local `.wal` antes do retorno. O próprio segmento serve para recuperação.
Se a última linha ficar incompleta, o hub entrega as linhas completas e
isola o arquivo em quarentena. Não há sincronização física a cada evento.
Uma queda de energia ainda pode causar perda.

O modo imediato reutiliza o arquivo aberto até o próximo flush ou até
atingir o limite do segmento. Para calcular esse limite, use o maior
múltiplo de `SOCKET_AUDIT_BATCH_MAX` que caiba no menor valor entre 500 e
`SOCKET_AUDIT_MAX_QUEUE`, com mínimo de um lote. No perfil 96/400 são
480 linhas por arquivo. Cada chamada individual continua escrevendo sua
linha antes de retornar. Na recuperação, o hub envia até 96 registros por
vez nesse perfil. Se um envio falhar, o arquivo inteiro permanece no disco.
O processo retoma do primeiro bloco sem confirmação. Após reinício, relê
o arquivo desde o início e deduplica pelos IDs originais. Por isso, o
contador de escritas confirmadas pode incluir IDs já presentes no banco.

O banco continua assíncrono. Disco lento e varredura inicial do volume podem
atrasar o relay. Meça p95 e p99 das chamadas durante os picos. Monitore
descarte, falha de disco e quarentena mesmo com a fila em memória zerada.
Ao desativar a escrita imediata, mantenha o diretório, a identidade da
réplica e uma versão que leia os segmentos até concluir a drenagem.

Use `recordSocketAuditEvents(inputs)` apenas para eventos já disponíveis
juntos. No modo imediato, cada escrita agrupa até 96 linhas, respeitando
o espaço no segmento e os limites configurados. Os produtores individuais
continuam usando `recordSocketAuditEvent` sem esperar novos eventos.
Resultados da admissão em lote não estimam a latência de chamadas individuais.

No ensaio de picos abaixo, use `RUN_AUDIT_PEAK=restart` para a parada
controlada no minuto 20, `crash` para interromper sem o último flush ou
`batch` para a mesma interrupção com os 950 eventos sintéticos já disponíveis
em lote. O teste recria os módulos e o registro do agente no mesmo processo,
com relógio virtual, volume temporário e banco simulado.

#### Capacidade por réplica

O [exemplo opcional do Compose](../../deploy/docker-compose.audit.example.yml)
usa um volume dedicado em `/var/lib/plug-audit`. Provisione o ponto de montagem
privado antes de iniciar e defina `AUDIT_INSTANCE_ID` com o mesmo ID estável
do hub dessa réplica. O exemplo substitui `HUB_INSTANCE_ID` no container.
Verifique a configuração sem imprimir segredos ou iniciar serviços.

```sh
docker compose --profile hub -f docker-compose.yml -f deploy/docker-compose.audit.example.yml config --quiet
```

O primeiro limite atingido prevalece. `SOCKET_AUDIT_SPOOL_MAX_BYTES` limita
os bytes de conteúdo dos lotes, com padrão de 64 MiB e faixa de 1 KiB a 10 GiB.
Reserve pelo menos um lote inteiro, inclusive quando o arquivo anterior
ainda aguarda confirmação. O exemplo reserva 512 MiB e 10.000 arquivos.
Temporários recuperados e quarentena consomem as duas cotas. Blocos, diretórios
e metadados do sistema de arquivos exigem margem adicional. Monitore inodes e
espaço livre no host. O limite de memória é em eventos, não em bytes.

Para dimensionar, meça eventos após amostragem e bytes por segundo no pico.
Com ciclos de duração `T` em segundos, estime arquivos por segundo como
`ceil(eventos por ciclo / eventos por arquivo) / T`. Use o tamanho do lote
no modo em memória e o limite do segmento no imediato. Use o menor tempo entre
arquivos restantes divididos pela taxa de arquivos e bytes restantes divididos
pela taxa de bytes. Se o disco parar de aceitar gravações, a proteção restante
é a memória livre em eventos dividida pela taxa de entrada.

Com lotes de 48, ciclos de 200 ms e 512 arquivos livres, 49 eventos por ciclo
geram dois arquivos por ciclo e esgotam a cota em cerca de 51 s. Com 240
eventos por ciclo são cinco arquivos e cerca de 20 s. Nesse último cenário
10.000 arquivos duram cerca de 400 s, se houver bytes suficientes. Para dar
tempo de agir, dimensione os 30% restantes após o primeiro aviso para cobrir
coleta, avaliação, entrega do alerta e tempo de resposta do operador.

#### Monitoramento e resposta

As [regras locais](alerts/socket_audit.yml) preservam os rótulos da réplica.
Colete a cada 5 s, com um destino distinto por processo, sem balanceador,
e marque alvos obrigatórios com `audit_spool="required"`. A regra de ausência
usa `up` e `plug_socket_audit_spool_enabled` (emitida somente quando ativa).
Monitore à parte a remoção de alvos da descoberta. Para o volume, configure
o node_exporter no host e ajuste o rótulo `mountpoint` ao dispositivo real.
Carregue só o arquivo de regras no Prometheus. O arquivo `.test.yml` é de teste.

```sh
cd docs/observability/alerts
promtool check rules socket_audit.yml
promtool test rules socket_audit.test.yml
```

- A cada 5 s, o maior uso relativo de bytes, arquivos com quarentena e memória
  gera aviso a partir de 70% e alerta crítico a partir de 90%, sem espera extra.
  O alerta de atraso usa 15 s de idade do evento mais antigo na fila ativa.
- Investigue imediatamente falhas de disco, quarentena, descarte, volume em
  somente leitura ou menos de 20% de espaço ou inodes livres. Confira o estado
  do PostgreSQL, a montagem, permissões e o espaço disponível. Amplie a
  capacidade antes de esgotá-la. Não apague lotes pendentes.
- Após recuperar o serviço, verifique queda de idade, bytes e lotes, ausência
  de novos descartes e estabilização de erros. Registre a janela de perda se
  houver descarte. Não repita comandos de negócio para recompor a auditoria.

#### Ensaio reproduzível de indisponibilidade

Na raiz do hub, use Node 26 e o ambiente de testes em memória.

```sh
npm test -- tests/unit/presentation/socket/hub/relay_audit_load.test.ts
```

O teste usa o dispatcher e o encaminhamento de respostas do relay, sockets
e Prisma simulados e disco temporário real. Cada resposta de `agent.getHealth`
gera um evento. O relógio virtual avança 200 ms por ciclo de quatro chamadas,
com sincronização do gravador entre ciclos. São 400 chamadas de referência,
2.400 durante 120 s de falha, uma rajada de dez e quatro durante a drenagem.
O banco volta na tentativa de 120 s após falhas em 0, 30, 60 e 90 s.

Em 15/12/2026, todas as 2.814 chamadas tiveram uma emissão e uma resposta
correta, sem reexecução. Os ciclos 359, 461 e 512 atingiram 70%, 90% e 100%
da cota de arquivos. O pico foi 412.160 bytes. Os limiares medidos na fila
antecedem o atraso da coleta e avaliação das regras testadas com promtool.
Foram recuperados 2.048 eventos pendentes e confirmados 2.452 no total.
A cota de arquivos descartou 360 eventos e o limite de memória reduzido
para oito descartou dois. A fila terminou vazia.

O tempo real medido com `hrtime` inclui a validação do envio e a espera
da resposta local. O p95 foi 0,57 ms na referência e 0,48 ms durante a
falha. A drenagem levou 245 ms, incluindo quatro chamadas concorrentes
com a recuperação. Esses valores variam por máquina e não estimam latência
de rede, vazão de PostgreSQL ou capacidade sustentada em produção.

Em ensaio separado, o chat do plug_agente exercitou diretamente a fila
com 240 eventos por segundo após amostragem, 40 minutos virtuais e as
cotas do exemplo Compose. A distribuição foi uniforme por ciclo.

| Lote e intervalo | Arquivos | Bytes | Recuperados | Descartados |
| --- | ---: | ---: | ---: | ---: |
| 48 a cada 200 ms | 10.000 | 146.890.000 | 480.000 | 96.000 |
| 96 a cada 400 ms | 6.000 | 176.262.000 | 576.000 | 0 |

Nas séries avaliadas com promtool, o primeiro cenário gerou aviso aos
23 min 20 s, crítico aos 30 min e alerta de descarte aos 33 min 25 s.
O segundo gerou alerta de atraso aos 15 s, sem alerta de capacidade ou
duplicatas na recuperação. O intervalo maior amplia a janela de perda
antes da persistência. Os padrões continuam em 48 e 200 ms.

#### Homologação opcional com picos e RPC durante a recuperação

Para simular o perfil 96/400 localmente, execute na raiz do hub em PowerShell
com a configuração de testes em memória. A simulação usa disco temporário
e Prisma e sockets simulados. O comando Compose apenas valida a configuração.

```powershell
$env:RUN_AUDIT_PEAK = "951" # Use "1" para repetir o perfil anterior de 288 com 10.000 arquivos
try { npm test -- tests/unit/presentation/socket/hub/relay_audit_peak.test.ts }
finally { Remove-Item Env:RUN_AUDIT_PEAK }
$env:AUDIT_INSTANCE_ID = "homolog-01"
docker compose --profile hub -f docker-compose.yml -f deploy/docker-compose.audit.example.yml -f deploy/docker-compose.audit.peak.example.yml config --quiet
```

O exemplo adicional de picos eleva a cota para 20.000 arquivos, mantendo
512 MiB e 50.000 eventos em memória. O exemplo base continua em 10.000.
Antes de aplicar a sobreposição, verifique se a versão do hub aceita o novo
teto, se há inodes livres no volume e se a métrica
`plug_socket_audit_spool_max_files` após a inicialização informa 20.000.

No perfil de 951 com escrita em memória, nove ciclos de um evento e um de 951 se repetiram 600 vezes.
O pico foi 11.400 arquivos (57%), 115.787.400 bytes e 951 eventos em memória.
Os 40 minutos virtuais levaram 67,77 s reais. O hub recuperou os 576.000
eventos sem descarte nem duplicação. As 6.407 RPCs receberam resposta única.
O p95 em ms foi 1,13 na referência (48 chamadas), 0,70 na queda (6.000)
e 0,76 durante a drenagem (359 em 7,31 s reais). O total confirmado foi
576.407. A fila terminou vazia. Com a cota anterior, o ensaio independente
do plug_agente registrou 71.034 descartes de auditoria no mesmo padrão.

Com escrita imediata individual, o mesmo padrão ocupou 6.600 arquivos
(33%) e 115.776.000 bytes. Para reproduzir a carga, substitua `951` por
`crash` no comando acima. Meça os 600 picos separadamente das chamadas
sem concorrência. Cada pico inclui uma RPC e 950 admissões individuais.

Em 15/12/2026, um ensaio local adicional no Windows com Node 26.15.0
comparou a revisão `1308e12` com a reutilização do arquivo por 480 linhas.
A ordem foi referência, candidato, candidato e referência. Cada rodada
começou com 48 RPCs e interrompeu o processo de teste com `SIGKILL` no
ciclo 3.000, sem flush. Outro processo retomou o mesmo volume temporário.
Nos 1.200 picos de cada versão, o p95 observado passou de 20,48 para
10,70 ms e o p99 de 26,01 para 12,64 ms. As duas rodadas do candidato
recuperaram todos os 576.000 eventos por queda e responderam às 12.509 RPCs
sem duplicação. Houve carga concorrente na máquina durante parte do ensaio.
Os tempos são exploratórios e não constituem garantia para outro volume.

O ensaio isolado do `plug_agente` repetiu a mesma ordem, com interrupção
e 1.200 picos por versão em cada cenário. Tempos em milissegundos.

| Cenário | p95 anterior | p95 novo | p99 anterior | p99 novo |
| --- | ---: | ---: | ---: | ---: |
| Uma RPC e 950 gravações individuais | 16,91 | 11,94 | 21,12 | 13,34 |
| 951 chamadas a `handleAgentRpcResponse` | 42,82 | 19,50 | 81,81 | 30,93 |

No primeiro cenário, o p95 durante a drenagem subiu de 0,58 para 0,69 ms.
No segundo, a medição cobre o pico inteiro até `setImmediate`, com rotas
preparadas, limites de 1.024 exclusivos do teste e sem rede. Houve sete
picos acima de 100 ms na referência e nenhum no candidato. As 1.152.459
respostas do candidato tiveram IDs únicos. Em outro teste, a interrupção
antes da confirmação do segundo bloco levou ao reenvio de 192 IDs de
auditoria. A deduplicação preservou os 951 registros únicos.

No ensaio local de 15/12/2026 com a cota anterior, cada grupo de cinco ciclos de 400 ms recebeu
48, 48, 48, 48 e 288 eventos. Cada ciclo incluiu uma resposta de
`agent.getHealth` pelo relay. Os demais eventos foram sintéticos.
Os 6.000 ciclos de queda virtual levaram 75,43 s reais. A fila chegou a
8.400 arquivos (84% da cota), 115.784.400 bytes e 288 eventos em memória.
Todos os 576.000 eventos da queda foram recuperados após 80 falhas de escrita.
O uso de arquivos cruzou o limiar de aviso de 70% e ficou abaixo de 90%.

Houve 48 RPCs de referência, 6.000 na queda e 546 durante a drenagem de
11,53 s reais. Os p95 locais foram 1,79 ms, 1,19 ms e 1,22 ms, respectivamente.
As 6.594 respostas chegaram sem repetição e os 576.594 registros foram
confirmados sem descarte ou duplicata. A cadência de recuperação depende
da máquina. O ensaio sincroniza o gravador por ciclo e não certifica vazão
de produção. Dimensione pelo padrão de picos, além da média de eventos.

## Tabela PostgreSQL `bridge_latency_traces` (latencia por fase)

Com `BRIDGE_LATENCY_TRACE_ENABLED=true`, o hub regista tempos por comando para: `POST /api/v1/agents/commands`, `agents:command` em `/consumers`, e pedidos `relay:rpc.request` (canal `relay`). A escrita e assincrona em lote (`BRIDGE_LATENCY_TRACE_*`), com limite de fila em memoria (`BRIDGE_LATENCY_TRACE_MAX_QUEUE`, defeito actual `50000`). Retencao: `BRIDGE_LATENCY_TRACE_RETENTION_*` + prune periodico (como auditoria). No shutdown, `flushPendingBridgeLatencyTraces()` drena a fila.

**Amostragem:** `BRIDGE_LATENCY_TRACE_SAMPLE_PERCENT` aplica-se a comandos **bem-sucedidos rapidos**; outcomes `error`, `timeout` e `abort` gravam sempre (quando a sessao de trace existe). `BRIDGE_LATENCY_TRACE_SLOW_TOTAL_MS` (> 0) forca persistencia se `total_ms` for igual ou superior.

**Colunas uteis:** `phases_sum_ms` (soma das fases em `phases_ms`), `phases_schema_version` (versao do conjunto de chaves; hoje 1), `total_ms` (parede). Comparar `phases_sum_ms` com `total_ms` ajuda a detetar fases em falta.

**Prometheus:** `plug_bridge_latency_trace_*` em `GET /metrics` (fila, escritas, drops, `persist_skipped`, `phases_mismatch`, prune). **Nao** expor `conversation_id` ou outros IDs de alta cardinalidade como *labels* Prometheus; correlacao fica na tabela / traces, nao nas series agregadas.

**OpenTelemetry:** `BRIDGE_LATENCY_TRACE_OTEL_ENABLED=true` cria span `bridge.command` por sessao (e necessario tracer configurado na app).

**Privacidade (antes de enfileirar):** `BRIDGE_LATENCY_TRACE_REDACT_USER_ID=true` grava `user_id` como NULL. `BRIDGE_LATENCY_TRACE_TRUNCATE_REQUEST_ID_CHARS` (> 0) corta o `request_id` persistido (reduz vazamento de correlacao em logs/DB).

**Consistencia `total_ms` vs fases:** `BRIDGE_LATENCY_TRACE_PHASES_MISMATCH_WARN_MS` (> 0) incrementa `plug_bridge_latency_trace_phases_mismatch_total` e regista DEBUG quando `|total_ms - phases_sum_ms|` excede o limiar (fases em falta ou relogio).

**Retencao relay:** `BRIDGE_LATENCY_TRACE_RELAY_RETENTION_DAYS` (opcional) aplica-se apenas a linhas com `channel = 'relay'`; se vazio, usa o mesmo prazo que `BRIDGE_LATENCY_TRACE_RETENTION_DAYS`.

### Materialized view `bridge_latency_trace_hourly_rollups`

`bridge_latency_trace_hourly_rollups` agora e **materialized view** (nao mais
VIEW normal). O objetivo e evitar re-agregar `bridge_latency_traces` inteira a
cada SELECT de dashboard. O refresh corre via
`REFRESH MATERIALIZED VIEW CONCURRENTLY`, coordenado por advisory lock entre
replicas. Intervalo: `BRIDGE_LATENCY_TRACE_ROLLUP_REFRESH_INTERVAL_MINUTES`
(defeito `10`; `0` desativa o scheduler).

Consulta tipica:

```sql
SELECT * FROM bridge_latency_trace_hourly_rollups
WHERE hour_utc > now() AT TIME ZONE 'UTC' - interval '24 hours'
ORDER BY hour_utc DESC, request_count DESC
LIMIT 50;
```

Nota operacional:

- a migracao cria indice unico na chave natural (`hour_utc`, `channel`, `outcome`, `json_rpc_method`) para suportar `CONCURRENTLY`;
- se o refresh falhar, leitores continuam a ver o **snapshot anterior** da materialized view;
- o refresh e seguro em multi-replica porque apenas uma replica vence o advisory lock por vez.

Exemplo minimo de dashboard Grafana (Prometheus): `docs/grafana/bridge_latency_trace_minimal.json` — apos importar, associa um datasource Prometheus ao painel.

Relay batch (`relay:rpc.request.batch`): importar `docs/grafana/relay_batch_dashboard.json`. Metricas chave:

- `rate(plug_socket_relay_batch_envelopes_accepted_total[5m])` — batches aceites
- `sum by (reason) (rate(plug_socket_relay_batch_envelopes_rejected_total[5m]))` — rejeicoes por motivo (inclui `rate_limited` quando o batch inteiro excede quota proporcional a `items.length`)
- `plug_socket_relay_batch_envelope_decode_avg_ms` — latencia media de decode do envelope (gauge por processo)
- `plug_socket_relay_batch_items_per_envelope_avg` — tamanho medio de batch aceite

Fases tipicas em `phases_ms` (REST / consumer; relay inclui `consumer_frame_decode_ms`, `relay_preflight_ms`, `relay_forward_to_consumer_ms`, `relay_stream_duration_ms` quando aplicavel):

| Chave | Significado |
| --- | --- |
| `transform_ms` | Paginacao, normalizacao JSON-RPC, atribuicao de `id` no hub |
| `dispatch_preflight_ms` | Validacao, registry, capacidade REST pendente |
| `queue_wait_ms` | Espera na fila por agente (`SOCKET_REST_AGENT_*`) |
| `encode_ms` | `encodePayloadFrameBridge` (gzip omitido abaixo de `PAYLOAD_FRAME_COMPRESS_MIN_BYTES`; ver `docs/configuration.md`) |
| `emit_to_socket_ms` | `emit` de `rpc:request` |
| `agent_to_hub_ms` | Do fim do emit ate a entrada sincrona do handler `rpc:response` |
| `inbound_decode_ms` | `decodePayloadFrameAsync` |
| `pending_resolve_ms` | Do fim do decode ate `resolve` da promessa REST/socket (inclui merge de stream SQL quando aplicavel) |
| `normalize_ms` | Serializacao HTTP (`normalizeAgentRpcResponse`) |
| `response_write_ms` | `res.json` ou `emit(agents:command_response)` |

Exemplo de analise (percentil aproximado do tempo agente+rede, em ms):

```sql
SELECT
  percentile_cont(0.95) WITHIN GROUP (ORDER BY (phases_ms->>'agent_to_hub_ms')::float)
    AS p95_agent_to_hub_ms
FROM bridge_latency_traces
WHERE created_at > now() - interval '1 hour'
  AND channel = 'rest'
  AND outcome = 'success';
```

Em producao, mantem a amostragem baixa (por exemplo 1–5%) para limitar I/O na base de dados.

### Alertas sugeridos (exemplos)

Ajusta `for` e limiares ao teu tráfego.

```promql
# Relay: chunks descartados por backpressure (deveria ser raro)
rate(plug_socket_relay_chunks_dropped_total[5m]) > 0.1

# Relay: emissões descartadas quando consumer desconecta durante stream
rate(plug_socket_relay_emit_discarded_consumer_gone_total[5m]) > 0

# Relay: shedding da fila outbound (backlog/p95)
rate(plug_socket_relay_outbound_queue_overload_rejected_total[5m]) > 0.1

# Relay: conversas expiradas por idle (normal; picos sustentados podem indicar clientes que abrem conversas e nunca fecham)
rate(plug_socket_relay_conversations_expired_total[5m]) > 0.5

# Idle enforcement: picos de disconnect por inactividade (ajustar limiar ao trafego base)
rate(plug_agent_idle_timeout_disconnect_total[5m]) > 0.2
rate(plug_consumer_idle_timeout_disconnect_total[5m]) > 0.5

# Engine.IO: erros de handshake/transport (scanners, protocol mismatch, TLS/proxy)
sum(rate(plug_socket_engine_connection_errors_total[5m])) > 0.1

# Namespace: falhas do adapter Redis ou erros por socket ligado
sum(rate(plug_socket_namespace_adapter_errors_total[5m])) > 0
sum(rate(plug_socket_namespace_socket_errors_total[5m])) > 0.05

# Fila outbound relay: backlog crescente (jobs enfileirados - concluídos)
plug_socket_relay_outbound_queue_backlog > 50

# Fila outbound relay: tails órfãos (jobs zumbis / hung)
plug_socket_relay_outbound_queue_orphaned_request_ids > 0
rate(plug_socket_relay_outbound_queue_orphaned_tails_swept_total[5m]) > 0

# Fila outbound relay: percentil p95 da duração dos jobs acima de limiar
plug_socket_relay_outbound_queue_job_duration_p95_ms > 100

# Fila outbound relay: percentil p99 da duração dos jobs acima de limiar
plug_socket_relay_outbound_queue_job_duration_p99_ms > 200

# Relay: respostas tardias do agente após timeout (agente lento ou clock skew)
rate(plug_socket_relay_late_response_after_timeout_total[5m]) > 0.1

# Relay: falha no job outbound com notificação sintética ao consumer (investigar encode/emit)
rate(plug_socket_relay_outbound_job_failure_notified_total[5m]) > 0

# Cache de overload stale (refresh parado)
rate(plug_socket_relay_outbound_queue_overload_state_refresh_total[5m]) == 0

# Shed load no namespace /consumers quando a fila relay entra em overload
rate(plug_socket_relay_outbound_queue_overload_rejected_total[5m]) > 0

# Circuito do agente a abrir frequentemente
rate(plug_socket_relay_circuit_open_rejects_total[5m]) > 0.05

# Redis dos rate limits HTTP em fallback/circuito aberto
plug_rest_http_rate_limit_redis_circuit_open > 0
rate(plug_rest_http_rate_limit_redis_runtime_command_errors_total[5m]) > 0.1

# Redis dos rate limits Socket em fallback/circuito aberto
plug_socket_rate_limit_redis_circuit_open > 0
rate(plug_socket_rate_limit_redis_fallback_events_total[5m]) > 0.1
rate(plug_socket_rate_limit_redis_runtime_command_errors_total[5m]) > 0.1

# Relay Socket: fila por agente crescendo ou rejeitando overload
plug_socket_relay_dispatch_total_queued_waiters > 0
rate(plug_socket_relay_dispatch_queue_full_rejected_total[5m]) > 0
rate(plug_socket_relay_dispatch_queue_wait_timeout_rejected_total[5m]) > 0

# PayloadFrame: assinatura HMAC rejeitada (investigar key_id, rotacao ou segredo incorreto)
rate(plug_payload_frame_signature_rejected_total[5m]) > 0

# Contrato inbound do plug_agente: strict rejeitando payloads fora do contrato
rate(plug_socket_agents_inbound_contract_validation_failed_total[5m]) > 0

# Contrato inbound em warn: usar durante staging/rollout para encontrar drift antes de strict
rate(plug_socket_agents_inbound_contract_validation_warn_total[5m]) > 0

# Delivery guarantee: retry por falta de ACK esgotado por caminho REST/relay
rate(plug_socket_bridge_ack_retry_exhausted_total{path="rest"}[5m]) > 0
rate(plug_socket_bridge_ack_retry_exhausted_total{path="relay"}[5m]) > 0

# Backoff propagado ao cliente Socket; picos podem indicar agente saturado ou policy externa
rate(plug_socket_consumers_retry_after_ms_propagated_total[5m]) > 0
rate(plug_socket_agents_command_retry_after_seconds_propagated_total[5m]) > 0

# Agentes registados com perfil antigo ou desconhecido
rate(plug_socket_agents_capability_profiles_total{status!="current"}[15m]) > 0

# REST bridge: muitas falhas
rate(plug_rest_bridge_requests_failed_total[5m])
  / clamp_min(rate(plug_rest_bridge_requests_total[5m]), 0.001) > 0.15

# Auditoria: eventos descartados por amostragem (esperado se amostragem < 100; em produção o defeito sem env é 25)
rate(plug_socket_audit_writes_sample_skipped_total[5m])

# Bridge latency traces: fila em memoria cheia (perda de amostras)
rate(plug_bridge_latency_trace_writes_dropped_queue_full_total[5m]) > 0

# Bridge latency traces: falhas de escrita persistentes
rate(plug_bridge_latency_trace_writes_failed_total[5m]) > 0.1

# Bridge latency traces: discrepancia total_ms vs soma das fases (definir limiar com PHASES_MISMATCH_WARN_MS)
rate(plug_bridge_latency_trace_phases_mismatch_total[5m]) > 0

# `agent:register_error` e conflitos de sessao: picos indicam rotacao de credencial, conflito de ownership,
# `session_active` (restauro/segundo PC com o mesmo agentId) ou taxa; logs `agent_register_error_emitted` em
# STDERR; contadores `plug_agent_session_*` e `plug_agent_session_register_rate_limited_total` em `GET /metrics`.
```

## Dashboards operacionais sugeridos

Para o relay Socket, um dashboard mínimo útil costuma incluir:

- taxa de `plug_socket_relay_rate_limit_*_rejected_total` por `scope`
- `plug_socket_relay_outbound_queue_backlog`
- `plug_socket_relay_outbound_queue_job_duration_p95_ms`
- `plug_socket_relay_outbound_queue_orphaned_request_ids`
- `rate(plug_socket_bridge_ack_retry_attempts_total{path="rest"}[5m])`
- `rate(plug_socket_bridge_ack_retry_attempts_total{path="relay"}[5m])`
- `rate(plug_socket_bridge_ack_retry_exhausted_total[5m])`
- `rate(plug_socket_relay_emit_discarded_consumer_gone_total[5m])`
- `rate(plug_socket_relay_conversations_expired_total[5m])`
- `rate(plug_agent_idle_timeout_disconnect_total[5m])` e `rate(plug_consumer_idle_timeout_disconnect_total[5m])`
- `sum by (code) (rate(plug_socket_engine_connection_errors_total[5m]))`
- `sum by (namespace) (rate(plug_socket_namespace_adapter_errors_total[5m]))` e `..._socket_errors_total`
- `rate(plug_socket_relay_outbound_queue_overload_rejected_total[5m])`

## Rollout do contrato plug_agente

Comece pela [validação cruzada](../plug_agente/communication_sync_plug_agente.md#validação-cruzada). Em um ambiente de homologação autorizado, siga estas etapas.

1. Rodar staging com `SOCKET_AGENT_INBOUND_CONTRACT_VALIDATION=warn`.
2. Monitorar `plug_socket_agents_inbound_contract_validation_warn_total` e logs
   `agent_inbound_contract_validation_failed`.
3. Corrigir qualquer drift no hub ou no agente antes de promover.
4. Trocar staging para `strict` e validar que nao ha rejeicoes.
5. Registre os resultados. A publicação depende dos [critérios de aceitação](../../contracts/persona-v2-release.json).

Rotacao de assinatura HMAC: seguir
[procedimento de rotação](../runbooks/payload_signing_key_rotation_runbook.md).

## Sinais uteis do relay

### Fila outbound: cleanup de tails órfãos

Cada `requestId` mantem uma cadeia serializada na fila outbound. Se uma cadeia
ficar sem progresso por tempo demais, o hub passa a trata-la como orfa/zumbi e
a remove no sweep periodico:

- `SOCKET_RELAY_OUTBOUND_TAIL_STALE_MS`
- `SOCKET_RELAY_OUTBOUND_SWEEP_INTERVAL_MS`

Metricas associadas:

- `plug_socket_relay_outbound_queue_orphaned_request_ids`
- `plug_socket_relay_outbound_queue_orphaned_tails_swept_total`

### Shed load em `/consumers`

Quando a fila outbound relay excede backlog ou latencia p95 configurados, o hub
passa a rejeitar temporariamente novos eventos relay de `/consumers` com
`SERVICE_UNAVAILABLE` e `retryAfterMs`:

- `SOCKET_RELAY_OUTBOUND_OVERLOAD_BACKLOG`
- `SOCKET_RELAY_OUTBOUND_OVERLOAD_P95_MS`

Metrica associada:

- `plug_socket_relay_outbound_queue_overload_rejected_total`

### Stream pull: orçamento restante

`relay:rpc.stream.pull_response` agora pode incluir metadados de orçamento da janela:

```json
{
  "success": true,
  "requestId": "req-123",
  "streamId": "stream-123",
  "windowSize": 32,
  "rateLimit": {
    "remainingCredits": 768,
    "limit": 1000,
    "scope": "user"
  }
}
```

Quando bloqueado por limite, o mesmo bloco `rateLimit` acompanha o erro
`RATE_LIMITED`.

Semantica de autorizacao, revogacao e conta ativa no relay:
`docs/api/client_agent_business_rules.md`.

## Logs e tracing

- O bridge preserva `traceparent` / `tracestate` no `meta` JSON-RPC quando o cliente envia.
- Spans opcionais do bridge: `BRIDGE_LATENCY_TRACE_OTEL_ENABLED` (ver acima). Para tracing geral da app, ver `docs/studies/scaling_and_roadmap.md`.

### Falhas em comandos REST e Socket

Procure `agent_command_failure` para falhas após a validação de
`POST /api/v1/agents/commands` ou `agents:command`. Agrupe por `channel`,
`reason` e `agentRef`. Confira `elapsedMs`, `method` (ou `batch`), `count`
e `status` quando disponível. No Socket o status é a classificação equivalente
do hub. O evento não cobre erros de negócio devolvidos pelo próprio agente.

| Motivo | Diagnóstico |
| ------ | ----------- |
| `catalog_missing`, `agent_inactive`, `access_denied` | Confira o cadastro e a autorização vigente. |
| `no_route`, `disconnected` | Ausência de rota ou agente conhecido sem conexão antes do envio. Veja o [contrato de agente offline](../api/api_rest_bridge.md#erros-http-proxy). |
| `client_aborted` | O hub observou o fechamento antecipado. Compare horário e duração com os 499 do Nginx. O hub omite o status e não consegue distinguir o usuário de um intermediário que fechou a conexão. |
| `agent_disconnected_in_flight` | O socket do agente caiu durante a espera. Consulte `agent_pending_request_disconnected` e `acked` na réplica responsável. |
| `delivery_uncertain` | A operação pode ter produzido efeitos, inclusive com `aborted: true`. Reconcilie o resultado. Nunca repita por falta de ACK. |
| `service_unavailable`, `command_failed` | Verifique a disponibilidade do hub, a presença distribuída e os demais sinais no mesmo horário. |

Os eventos usam referências HMAC truncadas por tipo de identificador, com
chave aleatória por processo. `actorRef`, `agentRef`, `httpRef`, `socketRef`
e `rpcRef` só são comparáveis no mesmo processo até o reinício, quando presentes.
O primeiro ID correlacionável representa o lote. Esses eventos omitem SQL,
parâmetros, tokens, identificadores originais e mensagens brutas de exceção.

## Adendo: sinais da degradacao controlada e deduplicacao

Esta rodada acrescentou sinais operacionais especificos para o endurecimento do
fluxo Socket do cliente:

- `plug_socket_custom_event_publish_distributed_recipient_count_circuit_opened_total`
- `plug_socket_custom_event_publish_distributed_recipient_count_circuit_rejected_total`
- `plug_socket_custom_event_publish_distributed_recipient_count_circuit_open`
- `plug_socket_consumer_client_agent_room_bootstrap_fetch_reused_total`
- `plug_socket_consumers_profile_push_recipient_fetch_reused_total`
- `plug_socket_agent_room_disconnect_triggered_total`
- `plug_socket_consumer_room_disconnect_triggered_total`

Leitura recomendada:

1. `..._distributed_recipient_count_failed_total` a subir com `..._circuit_opened_total` a zero indica degradacao curta, ainda dentro do cap local.
2. `..._circuit_rejected_total` > 0 indica que a contagem distribuida falhou vezes suficientes para o hub parar de publicar temporariamente.
3. `..._bootstrap_fetch_reused_total` e `..._profile_push_recipient_fetch_reused_total` devem crescer em reconnect storms ou rajadas de atualizacao de perfil; se ficarem sempre zerados, a deduplicacao nao esta a ser exercitada.
4. `..._room_disconnect_triggered_total` ajuda a distinguir revogacoes/bloqueios reais de churn normal de socket.
