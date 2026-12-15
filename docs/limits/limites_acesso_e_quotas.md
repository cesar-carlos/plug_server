# Limites de acesso e quotas

Este documento descreve os limites que podem **bloquear ou atrasar** pedidos de utilizadores, clientes Colmeia, agentes `plug_agente` e integrações HTTP/Socket. Inclui os **códigos HTTP**, **envelopes JSON** e **eventos Socket** devolvidos quando o limite é atingido.

## Camadas de proteção

O tráfego pode ser limitado em três níveis independentes:

```mermaid
flowchart TB
  client[Cliente / IP]
  nginx[Nginx — borda]
  app[plug_server — Express / Socket.IO]
  agent[plug_agente — no agente]

  client --> nginx
  nginx --> app
  app --> agent
```

| Camada | Onde configurar | Resposta típica |
| ------ | --------------- | --------------- |
| **Nginx** | `/etc/nginx/conf.d/01-plug-rate-limit.conf`, site `plug-server.*` | **503** (HTML ou corpo mínimo do Nginx) |
| **HTTP (app)** | `REST_*_RATE_LIMIT_*` no `.env` | **429** JSON (`TOO_MANY_REQUESTS`) |
| **Socket (app)** | `SOCKET_*_RATE_LIMIT_*`, filas `SOCKET_*_MAX_*` | Evento com `success: false` ou `agent:register_error` |
| **Agente** | Política no `plug_agente` (ex.: `client_token.getPolicy`) | JSON-RPC **`-32013`** propagado pelo hub |

**Convenção na app:** `REST_*_RATE_LIMIT_MAX=0` (ou equivalente Socket) **desliga** aquele limitador — o middleware deixa de contar pedidos.

A contagem global usa o IP de origem. Para comandos, o hub também aplica
um limite por identidade autenticada. Confira as chaves no
[middleware HTTP](../../src/presentation/http/middlewares/rate_limit.middleware.ts).

**Multi-réplica:** com `REST_RATE_LIMIT_REDIS_URL` / `SOCKET_RATE_LIMIT_REDIS_URL`, os contadores HTTP/Socket partilham estado via Redis. Sem URL, cada processo Node mantém contadores locais.

Os valores padrão vêm de [env.ts](../../src/shared/config/env.ts).
O [modelo de ambiente](../../.env.example) pode substituí-los. Confira os
valores efetivos na instância antes de estimar a capacidade disponível.

## Respostas HTTP quando um limite é atingido

### 429 — rate limit da aplicação (Express)

Todos os limitadores REST usam o envelope de erro centralizado:

```json
{
  "success": false,
  "message": "Too many requests, please try again later.",
  "code": "TOO_MANY_REQUESTS",
  "error": {
    "code": "TOO_MANY_REQUESTS",
    "message": "Too many requests, please try again later."
  },
  "requestId": "81877a93-ec20-4dde-9793-0db3d0cddae7"
}
```

A mensagem varia por grupo (ex.: credenciais, refresh, comandos de agente). O campo `code` no `error` mantém-se **`TOO_MANY_REQUESTS`** salvo indicação contrária abaixo.

**Headers úteis** (`express-rate-limit`, `standardHeaders: true`):

| Header | Significado |
| ------ | ----------- |
| `RateLimit-Limit` | Máximo de pedidos na janela |
| `RateLimit-Remaining` | Pedidos restantes na janela actual |
| `RateLimit-Reset` | Segundos restantes até o reinício da janela |
| `x-request-id` | ID de correlação (se middleware activo) |

Aguarde o intervalo indicado antes de uma nova tentativa elegível.
Se uma mutação já pode ter chegado ao agente, reconcilie o resultado com
os identificadores originais. Um prazo de espera não autoriza o reenvio.
Consulte as [regras de reconciliação](../PROJECT_OVERVIEW.md#desconexão-e-reconciliação).

### 503 — Nginx (`limit_req` / `limit_conn`)

Quando o **Nginx** rejeita na borda, a resposta é **503 Service Temporarily Unavailable**. O corpo costuma ser uma página HTML genérica do Nginx, **não** o JSON da aplicação.

Rotas afectadas e zonas — ver secção [Nginx (borda)](#nginx-borda).

**Acção recomendada:** backoff; verificar se o IP partilha NAT com muitos clientes (login/refresh são os mais sensíveis).

### 503 — filas e sobrecarga na aplicação (não é rate limit clássico)

Alguns caminhos devolvem **503** por **fila cheia** ou **agente offline**, não por contagem de pedidos por IP:

| Situação | Exemplo | Código / mensagem |
| -------- | ------- | ----------------- |
| Fila REST bridge por agente cheia | `POST /api/v1/agents/commands` lento | Verifique o erro da ponte e a espera na fila |
| Fan-out Socket excede destinatários | `POST /client/me/socket-events` | `503` com `retry_after_ms` em `error.details` |
| Agente conhecido mas offline | `agents/commands` | Resposta bridge normalizada (não 429) |

Correlacione o `requestId` com os logs do hub e do proxy antes de atribuir a causa.

### `Retry-After` em comandos de agente

Em `POST /api/v1/agents/commands`, se o **plug_agente** responder JSON-RPC com código **`-32013`** (rate limit no agente, ex.: `client_token.getPolicy`), o hub pode propagar:

```
Retry-After: <segundos>
```

Derivado de `error.data.retry_after_ms` ou `error.data.reset_at`. Em `client_token.getPolicy`, o motivo pode ser `client_token_get_policy_rate_limited`. Ver [`docs/api/api_rest_bridge.md`](../api/api_rest_bridge.md) (secção `client_token.getPolicy`).

---

## Limites HTTP (aplicação)

### Global — todos os pedidos `/api/v1` e `/auth`

| Variável | Padrão |
| --- | --- |
| `REST_GLOBAL_RATE_LIMIT_WINDOW_MS` | 900000 (15 min) |
| `REST_GLOBAL_RATE_LIMIT_MAX` | 300 por IP |

O [Express](../../src/app.ts) aplica o limite antes de interpretar o JSON
em `/api/v1` e `/auth`, inclusive nas rotas de saúde sob esse prefixo.

**Resposta:** 429, mensagem `"Too many requests, please try again later."`

### Login (password)

Limitador dedicado: `loginRateLimit` (`REST_LOGIN_RATE_LIMIT_*`).

| Variável | Padrão |
| -------- | ------- |
| `REST_LOGIN_RATE_LIMIT_WINDOW_MS` | 300000 (5 min) |
| `REST_LOGIN_RATE_LIMIT_MAX` | 200 |

**Rotas afectadas (além do global):**

| Método | Caminho |
| ------ | ------- |
| POST | `/api/v1/auth/login`, `/auth/login` |
| POST | `/api/v1/auth/agent-login` |
| POST | `/api/v1/client-auth/login` |

**Resposta:** 429, `"Too many login attempts, please try again later."`

### Registo, logout e outras credenciais

Limitador: `credentialAuthRateLimit` (`REST_CREDENTIAL_AUTH_RATE_LIMIT_*`).

| Variável | Padrão |
| -------- | ------- |
| `REST_CREDENTIAL_AUTH_RATE_LIMIT_WINDOW_MS` | 900000 (15 min) |
| `REST_CREDENTIAL_AUTH_RATE_LIMIT_MAX` | 25 |

**Rotas afectadas (além do global):**

| Método | Caminho |
| ------ | ------- |
| POST | `/api/v1/auth/register`, `/auth/register` |
| POST | `/api/v1/auth/logout`, `/api/v1/client-auth/logout` |
| POST | `/api/v1/client-auth/register` |
| POST | `/api/v1/client-auth/password-recovery/reset` |
| GET/POST | `/api/v1/auth/registration/*`, `/api/v1/client-auth/registration/*` |
| GET/POST | `/api/v1/client-access/*` (review, approve, reject, status) |
| POST/DELETE | [Delegações](../../src/presentation/http/routes/client_delegation.routes.ts) em `/api/v1/client-auth/persona-delegations`, incluindo verificação e revogação |
| GET/POST/PUT/DELETE | [PWA e Web Push](../pwa.md) em `/api/v1/client/me/pwa/*` |

**Não inclui:** login (acima) nem `POST .../refresh` (limitador separado abaixo).

**Resposta:** 429, `"Too many authentication attempts, please try again later."`

> **Nginx:** `plug_auth_strict` (90/min) só em **register** e **password-recovery/request**. **Login e refresh** usam `plug_api` (**150/s**, burst **900**). Ver [Login na prática](#login-na-prática).

### Refresh de token

Limitador: `tokenRefreshRateLimit` (`REST_TOKEN_REFRESH_RATE_LIMIT_*`).

| Variável | Padrão |
| -------- | ------- |
| `REST_TOKEN_REFRESH_RATE_LIMIT_WINDOW_MS` | 900000 (15 min) |
| `REST_TOKEN_REFRESH_RATE_LIMIT_MAX` | 400 |

**Rotas:**

- `POST /api/v1/auth/refresh`, `POST /auth/refresh`
- `POST /api/v1/client-auth/refresh`

**Resposta:** 429, `"Too many token refresh requests, please try again later."`

Cenário típico: dezenas de agentes no **mesmo IP** a renovar token após queda — **400/15 min** na app; na borda, refresh segue `plug_api` (150/s).

### Comandos de agente (REST)

| Variável | Padrão | Chave |
| -------- | ------- | ----- |
| `REST_AGENTS_COMMANDS_RATE_LIMIT_WINDOW_MS` | 60000 | — |
| `REST_AGENTS_COMMANDS_RATE_LIMIT_MAX` | 100 | JWT `sub` (utilizador) |
| `REST_AGENTS_COMMANDS_RATE_LIMIT_IP_MAX` | 0 | IP (`0` = desligado) |

**Rota:** `POST /api/v1/agents/commands`

**Resposta:** 429, `"Too many agent commands, please try again later."`

Veja os [timeouts do proxy](#nginx-borda).

### Perfil de agente (self-service)

| Variável | Padrão |
| -------- | ------- |
| `REST_AGENTS_SELF_PROFILE_RATE_LIMIT_WINDOW_MS` | 60000 |
| `REST_AGENTS_SELF_PROFILE_RATE_LIMIT_MAX` | 20 |

**Rota:** `PATCH /api/v1/agents/:agentId/profile`

**Resposta:** 429, `"Too many agent profile updates, please try again later."`

### Cliente Colmeia — pedido de acesso a agentes

| Variável | Padrão |
| -------- | ------- |
| `REST_CLIENT_ME_AGENTS_POST_RATE_LIMIT_WINDOW_MS` | 900000 |
| `REST_CLIENT_ME_AGENTS_POST_RATE_LIMIT_MAX` | 60 |

**Rotas:** `POST /api/v1/client/me/agents`, `POST .../agent-access-requests`

**Resposta:** 429, `"Too many client agent access requests, please try again later."`

### Cliente Colmeia — token por agente

| Variável | Padrão |
| -------- | ------- |
| `REST_CLIENT_ME_AGENT_TOKEN_PUT_RATE_LIMIT_WINDOW_MS` | 900000 |
| `REST_CLIENT_ME_AGENT_TOKEN_PUT_RATE_LIMIT_MAX` | 120 |

**Rota:** `PUT /api/v1/client/me/agents/{agentId}/client-token`

**Resposta:** 429, `"Too many client agent token updates, please try again later."`

### User owner — decisões de client (email)

| Variável | Padrão |
| -------- | ------- |
| `REST_ME_CLIENT_DECISION_RATE_LIMIT_WINDOW_MS` | 900000 |
| `REST_ME_CLIENT_DECISION_RATE_LIMIT_MAX` | 60 |

**Rotas:** `POST /api/v1/me/clients/{clientId}/registration/approve|reject`, `POST /api/v1/me/client-access-requests/{requestId}/approve|reject`

**Resposta:** 429, `"Too many client decision requests, please try again later."`

### Publicação de eventos Socket (REST)

| Variável | Padrão |
| -------- | ------- |
| `REST_SOCKET_EVENT_RATE_LIMIT_WINDOW_MS` | 60000 |
| `REST_SOCKET_EVENT_RATE_LIMIT_MAX` | 120 |

**Rota:** `POST /api/v1/client/me/socket-events`

**Resposta:** 429. Respostas **5xx** decrementam o contador (`skipFailedRequests`); **4xx** mantêm o hit.

### Thumbnail e recuperação de senha (cliente)

| Grupo | Padrão (janela / max) |
| ----- | ---------------------- |
| `REST_CLIENT_THUMBNAIL_RATE_LIMIT_*` | 60s / 20 |
| `REST_CLIENT_PASSWORD_RECOVERY_RATE_LIMIT_*` | 5 min / 10 |

**Respostas:** 429 com mensagens específicas de thumbnail ou password recovery.

### Admin

| Variável | Padrão |
| -------- | ------- |
| `REST_ADMIN_USER_STATUS_RATE_LIMIT_*` | 60s / 60 |

**Rota:** `PATCH /api/v1/admin/users/:id/status`

---

## Login na prática

Um único `POST /api/v1/client-auth/login` passa por **vários** limitadores:

```mermaid
sequenceDiagram
  participant C as Cliente
  participant N as Nginx
  participant A as plug_server

  C->>N: POST /api/v1/client-auth/login
  alt plug_api excedido (150/s + burst)
    N-->>C: 503
  else OK na borda
    N->>A: proxy
    alt REST_GLOBAL excedido
      A-->>C: 429 TOO_MANY_REQUESTS
    else REST_LOGIN excedido
      A-->>C: 429 login attempts
    else OK
      A-->>C: 200 tokens
    end
  end
```

O login passa pelos limites global e de login. O refresh passa pelos limites
global e de renovação. O grupo de cadastro e outras credenciais tem contador
próprio. Reutilize o token até perto de `exp` e evite renovações concorrentes.
Em caso de 429, observe [os cabeçalhos da resposta](#429--rate-limit-da-aplicação-express).

## Nginx (borda)

Ficheiros de referência: [`deploy/nginx/conf.d/01-plug-rate-limit.conf`](../../deploy/nginx/conf.d/01-plug-rate-limit.conf), [`docs/infrastructure/nginx_production.md`](../infrastructure/nginx_production.md) e o [site de exemplo](../../deploy/nginx/sites/plug-server.example.conf).

| Zona | Taxa | Burst | Onde aplica |
| ---- | ---- | ----- | ----------- |
| `plug_auth_strict` | **90/min** por IP | 30 | **Register** e **password-recovery/request** |
| `plug_api` | **150/s** por IP | 900 | `/api/v1/`, `/auth/` — login, refresh, commands, listagens |
| `plug_metrics` | **360/min** por IP | 60 | `GET /metrics` |
| `plug_conn` | **240 conexões simultâneas** por IP | — | Todo o virtual host |

**Timeout dedicado:** `POST /api/v1/agents/commands` — `proxy_read_timeout` / `proxy_send_timeout` **180s** (resto da API mantém 60s).

**Sem `limit_req` no exemplo:** `/socket.io`, `/docs/`, `/docs.json`, `/openapi.json`, `/assets/`, `/uploads/`, `/` (landing).

**Rejeição por limite do Nginx:** **503** — não inclui `requestId` da app. Diagnosticar em `/var/log/nginx/error.log` (`limiting requests` ou `limiting connections`).

---

## Limites Socket.IO

### Rate limits por janela (configuráveis)

A janela padrão do relay é de 10 segundos (`SOCKET_RELAY_RATE_LIMIT_WINDOW_MS`).

| Variável | Padrão | Evento / contexto |
| -------- | ------- | ----------------- |
| `REST_AGENTS_COMMANDS_RATE_LIMIT_*` | 60s / 100 | `agents:command` (mesmos números; contador **independente** do REST) |
| `SOCKET_CUSTOM_EVENT_PUBLISH_RATE_LIMIT_*` | 60s / 120 (espelha REST socket event) | `socket:event.publish` |
| `SOCKET_CUSTOM_EVENT_SUBSCRIPTION_RATE_LIMIT_*` | 60s / 240 | `socket:event.subscribe` / `unsubscribe` |
| `SOCKET_RELAY_RATE_LIMIT_MAX_CONVERSATION_STARTS` | 8 | `relay:conversation.start` |
| `SOCKET_RELAY_RATE_LIMIT_MAX_REQUESTS` | 64 | `relay:rpc.request` |
| `SOCKET_RELAY_RATE_LIMIT_MAX_STREAM_PULL_CREDITS` | 1000 | créditos stream pull relay |
| `SOCKET_AGENTS_STREAM_PULL_RATE_LIMIT_MAX_CREDITS` | 0 | `agents:stream_pull` legacy |
| `SOCKET_AGENT_REGISTER_RATE_LIMIT_*` | 0 / 0 | `agent:register` por `(userId, agentId)` |
| `SOCKET_AGENT_HEARTBEAT_RATE_LIMIT_*` | 60s / 240 | `agent:heartbeat` por socket `/agents` |

**Resposta Socket (consumidor `/consumers`):** envelope canónico, exemplo:

```json
{
  "success": false,
  "requestId": "corr-123",
  "error": {
    "code": "RATE_LIMITED",
    "message": "Per-socket inflight gate exceeded",
    "statusCode": 429
  }
}
```

Códigos comuns: `RATE_LIMITED`, `TOO_MANY_REQUESTS` (janela de comandos).

### Portão de inflight por socket (não é janela temporal)

| Variável | Padrão |
| -------- | ------- |
| `SOCKET_CONSUMER_MAX_INFLIGHT_PER_SOCKET` | 32 |
| `SOCKET_CUSTOM_EVENT_PUBLISH_MAX_INFLIGHT_PER_SOCKET` | 0 (partilha o teto acima) |

Limita comandos **paralelos** na mesma ligação Socket. Quando o teto dedicado
de custom publish é `0`, `socket:event.publish` partilha o primeiro contador;
um valor dedicado `> 0` cria um segundo teto independente. Acima do teto
aplicável, o hub devolve `RATE_LIMITED` imediato (`"Per-socket inflight gate exceeded"`).

### Filas e sessão de agente (podem bloquear sem rate limit)

Os limites de fila são independentes das quotas por janela. Confira os
[padrões e as opções de ajuste](../performance/performance_hub_agent.md)
antes de aumentar o paralelismo.

| Recurso | Variável | Padrão |
| --- | --- | --- |
| Sessão duplicada | `SOCKET_AGENT_SESSION_POLICY` | `reject_active` |
| Pendências globais da ponte REST | `SOCKET_REST_MAX_PENDING_REQUESTS` | 10000 |
| Comandos simultâneos por agente | `SOCKET_REST_AGENT_MAX_INFLIGHT` e `SOCKET_RELAY_AGENT_MAX_INFLIGHT` | 32 por canal |
| Vagas na fila por agente | `SOCKET_REST_AGENT_MAX_QUEUE` e `SOCKET_RELAY_AGENT_MAX_QUEUE` | 64 por canal |
| Espera máxima por vaga | `SOCKET_REST_AGENT_QUEUE_WAIT_MS` e `SOCKET_RELAY_AGENT_QUEUE_WAIT_MS` | 200 ms por canal |
| Conversas relay por consumidor | `SOCKET_RELAY_MAX_CONVERSATIONS_PER_CONSUMER` | 20 |

**`agent:register_error` (JSON plano, namespace `/agents`):**

```json
{
  "code": -32013,
  "reason": "rate_limited",
  "message": "Too many agent registration attempts in a short period. Wait before retrying agent:register.",
  "details": { "agentId": "...", "userId": "...", "policy": "reject_active" }
}
```

| `reason` | Acção no agente |
| -------- | --------------- |
| `rate_limited`, `transient_failure` | Reagendar `agent:register` com backoff |
| `session_active` | Outra sessão activa — fechar noutro dispositivo ou esperar disconnect |
| Outros | Ciclo de reconexão completo |

Código `-32013` alinha-se com rate limit JSON-RPC no ecossistema plug.

### Idle disconnect (não é quota de pedidos)

| Variável | Padrão | Efeito |
| -------- | ------- | ------ |
| `SOCKET_AGENT_IDLE_TIMEOUT_MS` | 30 min | Desliga socket `/agents` inactivo |
| `SOCKET_CONSUMER_IDLE_TIMEOUT_MS` | 30 min | Desliga `/consumers`; emite `app:error` `CONSUMER_IDLE_TIMEOUT` |

---

## Regras de negócio (não são rate limit HTTP)

| Regra | Variável | Resposta típica |
| ----- | -------- | --------------- |
| Máximo de tentativas de pedido de acesso cliente→agente | `CLIENT_AGENT_ACCESS_MAX_RETRIES` (8) | 409 / erro de domínio |
| Conta inactiva ou pendente | — | **401** / **403** (`requireAuth*`) |
| CORS origem não listada | `CORS_ORIGIN` | Erro CORS no browser |
| Acesso revogado a agente | — | **403** em rotas `client/me/agents` |

Ver [`docs/api/client_agent_business_rules.md`](../api/client_agent_business_rules.md) e [`docs/api/user_status.md`](../api/user_status.md).

---

## Observabilidade

Métricas Prometheus em `GET /metrics` (admin JWT):

| Métrica (prefixo) | Significado |
| ----------------- | ----------- |
| `plug_rest_http_rate_limit_global_rejected_total` | Rejeições REST global |
| `plug_rest_http_rate_limit_login_rejected_total` | Login |
| `plug_rest_http_rate_limit_credential_auth_rejected_total` | Cadastro e demais credenciais |
| `plug_rest_http_rate_limit_token_refresh_rejected_total` | Refresh |
| `plug_rest_http_rate_limit_agents_commands_*_rejected_total` | Commands REST |
| `plug_socket_agents_command_rate_limit_rejected_total` | Commands Socket |
| `plug_socket_relay_rate_limit_*_rejected_total` | Relay |
| `plug_agent_session_register_rate_limited_total` | `agent:register` limitado |

**Alertas prontos:** [`docs/observability/alerts/rate_limits.yml`](../observability/alerts/rate_limits.yml) (rejeições sustentadas 429). Complementar com grep em `/var/log/nginx/error.log` por `limiting requests` / `limiting connections` (503 HTML).

Ver [`docs/observability/observability.md`](../observability/observability.md).

---

## Resumo rápido para clientes

| Sintoma | Provável causa | O que fazer |
| ------- | -------------- | ----------- |
| **429** JSON `TOO_MANY_REQUESTS` | App (`REST_*_RATE_LIMIT_*`) | Ler `RateLimit-Reset`; ver [`alerts/rate_limits.yml`](../observability/alerts/rate_limits.yml) |
| **503** HTML em login/refresh | Nginx `plug_api` (150/s) | Verificar a origem do 503 e o limite por IP |
| **503** HTML em register / password-recovery | Nginx `plug_auth_strict` (90/min) | Backoff intencional anti-abuso |
| **429** / `RATE_LIMITED` no Socket | Janela ou inflight por socket | Esperar janela; reduzir paralelismo na mesma ligação |
| Timeout ou **503** em `agents/commands` | Falha na fila, no agente ou no proxy | Verificar o envio e reconciliar possíveis efeitos antes de qualquer nova ação |
| **`Retry-After`** em commands | Rate limit no **plug_agente** | Respeitar segundos indicados |
| `agent:register_error` `session_active` | Política `reject_active` | Encerrar sessão duplicada |

---

## Alterar limites

1. Editar `.env` (app) e/ou ficheiros Nginx em `deploy/nginx/`.
2. `nginx -t && systemctl reload nginx` (borda).
3. Para mudanças de ambiente, reiniciar o processo Node pelo procedimento autorizado da instância.
4. Confirmar valores activos: variáveis no boot, métricas de rejeição, teste controlado com `RateLimit-Remaining`.

Para defaults e notas de tuning: [`docs/configuration.md`](../configuration.md).
