# Migracao do `plug_agente` para namespaces

> **Estado (2026):** migracao **concluida no default**. O hub rejeita o namespace
> `/` (`NAMESPACE_DEPRECATED`). Default de `SOCKET_AGENT_ROLES` e **`agent`**
> apenas. Esta pagina permanece como runbook de rollout / rollback e tabela de
> `agent:register_error`.

## Objetivo

Padronizar o `plug_agente` para usar o namespace `/agents` e autenticar-se com
token de agente, em vez de reutilizar o namespace padrao `/`.

## Estado esperado

O fluxo alvo no hub e:

1. obter token via `POST /api/v1/auth/agent-login`
2. conectar com `io("/agents")`
3. autenticar no handshake com esse token; após sucesso o hub entra na sala `agent:principal:{JWT sub}` e só então emite `connection:ready` (mesma ideia que em `/consumers`: salas de identidade antes do ready)
4. emitir `agent:register`
5. aguardar `agent:capabilities`
6. emitir `agent:ready` quando anunciar `extensions.protocolReadyAck`

## Endpoints relevantes

- `POST /api/v1/auth/agent-login`
- `POST /api/v1/auth/refresh`
- `POST /api/v1/auth/logout`

Payload minimo de login:

O exemplo vale para `installationVersion` zero. Após a
[recuperação do agentId](../runbooks/agent_installation_recovery.md), inclua
também `installationId` e `installationSecret` a cada login.

```json
{
  "email": "agent@example.com",
  "password": "secret",
  "agentId": "00000000-0000-0000-0000-000000000000"
}
```

## Compatibilidade (rollback / migracoes graduais)

Default atual:

- namespace `/agents` apenas
- `SOCKET_AGENT_ROLES=agent`

Para rollout gradual legado, o hub **ainda pode** aceitar
`SOCKET_AGENT_ROLES=agent,user` — tratar como **compat/rollback**, nao como
estado alvo de producao.

## Ordem de rollout (historico / se ainda necessario)

1. Deploy do `plug_server` (compat temporaria so se agents antigos usarem `role: user`).
2. Atualizar o `plug_agente` para conectar a `/agents`.
3. Migrar autenticacao do agente para `POST /api/v1/auth/agent-login`.
4. Validar `agent:register`, `agent:capabilities` e `agent:ready`.
5. Garantir `SOCKET_AGENT_ROLES=agent` (sem `user`).

## Falhas comuns e respostas do hub

Toda rejeicao do `agent:register` chega no agente pelo evento dedicado
**`agent:register_error`** em **JSON puro** (sem `PayloadFrame`) com a forma
`{ code, reason, message, details? }`. O agente usa `reason` para decidir reagendar ou
forcar reconexao.

| Falha | `reason` | Codigo | Estrategia recomendada no agente |
| ----- | -------- | ------ | -------------------------------- |
| Conectar em `/` em vez de `/agents` | (handshake) | (`app:error` legado) | reconectar usando `/agents` |
| Token sem `agent_id` ou role nao permitida | `authentication_failed` | `-32001` | renovar credencial/agent-login e reconectar |
| `agentId` do token != `agentId` em `agent:register` | `authentication_failed` | `-32001` | reconectar com agent-login correto |
| `agentId` ja pertence a outro `User` (`AGENT_ALREADY_LINKED`) | `unauthorized` | `-32002` | reconectar com credencial do owner correto, nao retentar |
| Ja existe sessao activa para o mesmo agente (`reject_active`) | `session_active` | `-32014` | fechar o agente no outro equipamento ou aguardar; backoff com jitter antes de novo `agent:register` |
| Payload nao decodifica (`PayloadFrame` invalido) | `invalid_payload` | `-32009` | corrigir encoder/signature e reconectar |
| Schema zod do `agent:register` falhou (capabilities mal formados, etc.) | `invalid_request` | `-32600` | corrigir payload e reconectar |
| Falha temporaria do hub | `transient_failure` | `-32603` | **reagendar** novo `agent:register` apos backoff |
| Rejeicao por taxa (`agent:register`) | `rate_limited` | `-32013` | **reagendar** apos `Retry-After`/backoff |
| Erro nao categorizado | `internal_error` | `-32603` | reagendar com backoff conservador |

Substituicao de sessao (`SOCKET_AGENT_SESSION_POLICY=takeover_disconnect_previous`): o socket antigo pode receber **`agent:session.superseded`** e depois ser desligado; tratar como sessao invalidada e reexibir estado ao utilizador.

Enviar RPC antes do protocolo ficar pronto continua a ser rejeitado pelo hub
com `-32600` (`protocol_not_ready`); o agente deve esperar
`agent:capabilities` e (quando anuncia `extensions.protocolReadyAck`)
emitir `agent:ready` antes do primeiro `rpc:request`.

## Leituras relacionadas

- `docs/PROJECT_OVERVIEW.md`
- `docs/api/api_rest_bridge.md` (secao *Falhas de `agent:register` ate o ownership ser criado*)
- `docs/socket/socket_relay_protocol.md`
- `docs/configuration.md` (secao *Validacao de `agent:register`*)
