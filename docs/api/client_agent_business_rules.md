# Regras de acesso de User, Agent e Client

Este guia define propriedade, aprovação, revogação e autorização em HTTP e
Socket.IO. Use o prefixo `/api/v1` nas rotas abaixo. Para os formatos de
mensagem, consulte a [ponte REST e OpenAPI](api_rest_bridge.md#como-ler-este-documento),
o [relay](../socket/socket_relay_protocol.md) e o [guia do cliente](../socket/socket_client_sdk.md).

## 0) Resumo executivo do modelo

Um User pode gerir o cadastro de um Client e outro User pode ser o
proprietário do Agent solicitado. A aprovação do cadastro permite autenticar
o Client. Somente o proprietário do agente decide a solicitação de acesso.
O vínculo concedido vale para o par Client e Agent.

- [Registro e propriedade](#21-fluxo-de-ownership-automatica-do-agent)
- [Solicitação](#31-solicitar-acesso), [decisão](#32-aprovarrejeitar) e [revogação](#33-revogar-acesso)
- [Bloqueio e efeitos no Socket](#4-bloqueio-revogacao-e-efeito-em-socket)
- [Delegação para persona-v2](#delegação-de-identidade-client-para-persona-v2) e [concessões de gestão](management_grants.md)

## 1) Entidades e responsabilidades

### `User`

- e o gestor principal da conta
- e owner dos seus `Agent`s (ownership exclusivo por agente)
- e owner dos seus `Client`s
- aprova ou rejeita pedidos de acesso de `Client` aos seus `Agent`s

### `Agent`

- representa a instancia plug_agente conectada ao hub
- possui owner unico (um unico `User`) via `AgentIdentity`
- pode ser acessado por varios `Client`s, mas somente apos aprovacao
- seu ownership nasce automaticamente no fluxo de autenticacao e registro do agente

### `Client`

- pertence a um unico `User` (gestor)
- autentica com principal proprio (`principal_type: "client"`)
- nasce em `pending` no cadastro publico e so ativa apos aprovacao do owner (`User`) informado por `ownerEmail`
- se `ownerEmail` nao existir ou nao estiver apto para aprovar, a API publica responde com validacao generica (sem revelar estado da conta)
- pode solicitar acesso a varios `Agent`s
- somente executa comandos nos `Agent`s para os quais recebeu aprovacao

## 2) Ownership e fonte de verdade

### Ownership de `Agent`

- fonte de verdade: `AgentIdentity`
- regra: um `agentId` so pode estar vinculado a um `userId` owner
- `Agent.lastLoginUserId` e atributo operacional (ultimo login), nao substitui ownership
- o ownership nao e criado manualmente por endpoint
- o ownership oficial so e confirmado quando o agente conclui `agent:register`

### Ownership de `Client`

- cada `Client` e vinculado a um `userId` owner
- esse owner e usado para governanca de cadastro e bloqueio do `Client`

## 2.1 Fluxo de ownership automatica do Agent

O `agent-login` emite a credencial da sessão. No primeiro `agent:register`
válido de um ID novo, o hub cria o cadastro e vincula o proprietário. Um
novo registro do mesmo proprietário mantém o vínculo, sujeito à versão da
instalação e à [reserva de sessão](../configuration.md#registro-e-prontidão-do-agente).
O hub recusa outro proprietário e IDs retirados.

O catálogo oferece leitura em `GET /api/v1/agents/catalog` e
`GET /api/v1/agents/catalog/{agentId}`. O `DELETE` administrativo desativa
o agente. A desativação e o bloqueio da conta preservam o vínculo histórico.

A [recuperação após reinstalação](../runbooks/agent_installation_recovery.md)
preserva o ID original, o proprietário e os acessos. A exclusão automática
se limita ao [provisório elegível](../runbooks/agent_installation_recovery.md#quando-o-provisório-pode-ser-excluído).

### Perfil no catalogo: versao, pull sync e tempo real

- O RPC `agent.getProfile` deve preferencialmente devolver `profile_version` (inteiro monotonico alinhado ao servidor). Agentes legados podem omitir o campo; o hub aplica regras de _fallback_ ao sincronizar.
- O _pull sync_ no registo compara a versao remota com a do catalogo: versao remota **menor** que a do servidor é ignorada (servidor mais novo); versao **igual** com **conteudo** de perfil diferente falha o sync (divergencia operacional a resolver antes de novo registo/sync).
- O proprio agente (JWT de `agent-login`) pode atualizar o perfil por HTTP em `PATCH /api/v1/agents/{agentId}/profile` com patch parcial; o OpenAPI em `/docs` descreve `expectedProfileVersion` (CAS), `Idempotency-Key` / `idempotencyKey` e respostas `409` quando aplicavel.
- Quando ligado ao namespace `/agents`, o proprio agente tambem pode enviar `agent:profile.update` em `PayloadFrame`; o payload usa `snake_case` (`trade_name`, `postal_code`, `profile_version`, `expected_profile_version`, `idempotency_key`) e o hub responde em `agent:profile.updated` com `success=true|false`, `agent_id`, `profileVersion`, `profileUpdatedAt` e o snapshot atualizado quando a escrita e aceite.
- Respostas HTTP e listagens de catalogo expoem `profileVersion` (e `profileUpdatedAt` quando existir) para clientes e administracao acompanharem revisoes.
- `Client` com acesso aprovado ao agente, ligado ao namespace `/consumers`, pode receber push `client:agent.profile.updated` (envelope `PayloadFrame`) quando o catalogo desse agente é atualizado, para refrescar UI sem novo `GET`. O payload logico inclui tipicamente `agent_id`, `profile_version`, `profileUpdatedAt`, `changed_fields` e `source`.

### Manutencao operacional dos dados satelite

- `agents`, `agent_identities` e `client_agent_accesses` sao dados vivos e nao usam TTL automatica.
- `agent_profile_revisions` e `agent_profile_write_idempotencies` sao podados por job periodico de manutencao; a retencao e controlada por `AGENT_PROFILE_*` no ambiente.
- pedidos `Client -> Agent` com token de aprovacao expirado deixam de depender apenas de leitura tardia: o servidor varre `client_agent_access_approval_tokens` vencidos e marca `client_agent_access_requests` pendentes como `expired`.

## 3) Fluxo de acesso Client -> Agent

### 3.1 Solicitar acesso

Endpoint principal:

- `POST /api/v1/client/me/agents`

Regras:

- o `Client` envia uma lista de `agentIds`
- cada `agentId` deve existir no catalogo
- para cada `agentId`, o servidor resolve o owner via `AgentIdentity`
- se acesso ja existe em `ClientAgentAccess`, marca como `alreadyApproved` (nao envia email)
- com `firstOnly: true`, o primeiro pedido cria somente pares sem histórico. Um pedido existente sem vínculo gera 409, inclusive se surgir entre leitura e gravação. Um vínculo vigente retorna `alreadyApproved`
- sem `firstOnly`, se nao existe linha em `ClientAgentAccess`, cria ou reabre pedido `ClientAgentAccessRequest` com status `pending` (inclui `approved` sem linha de acesso, `rejected`, `expired`, `revoked`, etc.)
- gera token de aprovacao e notifica o owner do agente quando o fluxo entra em `pending`; em producao, quando o outbox de email esta habilitado, as notificacoes sao enfileiradas para evitar bloquear o request HTTP com N envios SMTP
- resposta JSON inclui `requested`, `alreadyApproved`, `newRequests`, `reopened`, `debounced` (este ultimo quando um segundo `POST` chega ainda `pending` dentro da janela `CLIENT_AGENT_ACCESS_REQUEST_EMAIL_DEBOUNCE_MS` — sem novo email)
- listagens de pedidos usam paginação/filtros no repositório para evitar carregar todo o histórico em memória antes de paginar
- rate limit por cliente em `POST /api/v1/client/me/agents` (`REST_CLIENT_ME_AGENTS_POST_RATE_LIMIT_*`)
- rate limit por cliente em `PUT /api/v1/client/me/agents/{agentId}/client-token` (`REST_CLIENT_ME_AGENT_TOKEN_PUT_RATE_LIMIT_*`)
- `retryCount` so incrementa em reopen apos `rejected` / `expired` / `revoked` (ou `approved` sem linha de acesso); reenvio de email ainda `pending` (apos debounce) nao consome a cota de retries
- depois de aprovado, o `Client` pode consultar os dados gerais e de perfil desses agentes pela propria area `/client/me/agents`
- introspecao da politica de autorizacao do `client_token` no plug_agente (sem executar SQL): RPC `client_token.getPolicy` via `POST /api/v1/agents/commands` ou Socket, quando o agente expuser o metodo; contrato e limites em `docs/api/api_rest_bridge.md`

### 3.2 Aprovar/Rejeitar

Endpoints:

- `POST /api/v1/client-access/approve`
- `POST /api/v1/client-access/reject`
- `GET /api/v1/client-access/status`
- `GET /api/v1/client-access/review` (pagina HTML de revisao)
- `POST /api/v1/client/me/agent-access-requests/{requestId}/retry` (cliente autenticado)

Regras:

- A decisão pública exige token válido da rodada vigente e pedido pendente. Na caixa autenticada, valide o proprietário do agente. Consulte as [provas de revisão e tentativa](management_mcp.md#decisões-por-rodada).
- Em `GET /api/v1/client-access/status`, um token de rodada anterior ainda armazenado retorna `expired` sem expirar o pedido novo. Se o token vencido pertence à rodada atual, o hub marca o pedido pendente como expirado.
- `Client` deve continuar `active` no momento da aprovacao
- `Agent` deve continuar `active` no momento da aprovacao
- aprovacao cria (ou mantem) vinculo em `ClientAgentAccess`
- rejeicao nao cria vinculo
- ao aprovar/rejeitar, pedido sai de `pending` para status final
- ao aprovar ou rejeitar, `Client` recebe notificacao por email
- se o owner decidir por rota autenticada (`/api/v1/me/client-access-requests/{requestId}/approve|reject`), qualquer token publico pendente daquele pedido e invalidado
- se a rejeicao tiver sido feita por engano, o proprio `Client` pode chamar a rota de retry autenticada; o pedido volta a `pending`, recebe novo token e o owner do agente recebe novo email
- rotas publicas baseadas em token devem ser limitadas por rate limit; a pagina HTML de revisao e sempre read-only em `GET`, com mutacao somente pelos formularios `POST`
- quando a transacao de aprovacao/rejeicao falha em infra/persistencia, as rotas publicas retornam HTML amigavel `503` com `requestId` visivel e logs estruturados (`client_agent_access_txn_failed` / `client_agent_access_txn_prisma_error`)
- observabilidade do fluxo publico inclui metricas Prometheus para `started`, `outcomes` e `latency` por decisao (`approve` / `reject`) via `GET /metrics`
- Em navegadores de e-mail, confira o [tratamento de `Origin: null`](user_status.md#public-approval-links-and-cors) e os [testes das decisões públicas](../../tests/integration/client_agents.integration.test.ts).

### 3.2.1 Retentativas de aprovacoes por email

Endpoints:

- `POST /api/v1/auth/registration/retry`
- `POST /api/v1/client-auth/registration/retry`
- `POST /api/v1/client/me/agent-access-requests/{requestId}/retry`

Regras:

- um pedido de acesso sem vínculo pode reabrir a partir de `rejected`, `expired`, `revoked` ou `approved`, respeitando a cota. Com vínculo vigente, `approved` retorna `alreadyApproved`
- no console, o corpo de `/retry` leva em conjunto `agentId`, `action`, `expectedStatus` e `expectedRevision`. A ação `resend` vale para `pending`. A ação `reopen` exige um estado elegível. O servidor confere titularidade, situação e revisão. Em conflito (409), releia o pedido antes de uma nova decisão
- dentro do intervalo, `debounced` preserva a pendência sem aviso. Fora dele, o reenvio com prova atualiza a revisão e mantém a rodada e a cota de reabertura. O corpo vazio segue disponível para clientes legados
- cadastros publicos (`User` e `Client`) respondem genericamente com `202` para contas inexistentes, senha incorreta ou status nao elegivel
- retry de `Client` exige `ownerEmail`, email/senha do client e owner ativo; reabre `rejected -> pending` ou reenvia aprovacao para `pending` com link publico expirado
- retry de acesso `Client -> Agent` exige JWT de `Client` ativo e ownership do pedido pelo client autenticado

### 3.3 Revogar acesso

Endpoint:

- `DELETE /api/v1/client/me/agents` (corpo JSON `agentIds`)
- `DELETE /api/v1/client/me/agents/{agentId}` (alternativa sem corpo)

Regras:

- remove vinculos existentes em `ClientAgentAccess` para os `agentIds` informados
- se existir `ClientAgentAccessRequest` com status `approved` para o mesmo par cliente+agente, o pedido passa a `revoked` com motivo `client_revoked_access` (alinhado com o estado real de acesso)
- para voltar a solicitar o agente, confira o vínculo e use a reabertura explícita em `/retry`. O acesso exige nova aprovação
- nao altera ownership do agente
- operacao idempotente para itens ja removidos
- quando a revogacao acontece e o `Client` tem socket ativo em `/consumers`, o hub encerra a sessao com `app:error.code = "AGENT_ACCESS_REVOKED"`; isto reduz a janela em que uma sessao antiga continuaria viva apenas confiando no guard por evento

### 3.4 Consultar agentes aprovados

Endpoints:

- `GET /api/v1/client/me/agents`
- `GET /api/v1/client/me/agents/{agentId}`

Regras:

- o `Client` pode consultar apenas agentes aprovados em `ClientAgentAccess`
- a listagem retorna dados gerais e de perfil do agente ja liberado para aquele `Client`
- a consulta individual por `agentId` retorna `403` quando o agente nao estiver aprovado para aquele `Client`
- a listagem suporta filtros por `status`, busca por `search` e paginacao com `page` e `pageSize`
- `isHubConnected` informa a [presença observada](../../src/presentation/socket/hub/agent_hub_connection.ts) naquele instante. Sem presença distribuída vale o registro local. Com presença Redis habilitada, o hub também consulta as rotas de outras réplicas.
- O estado do cadastro, a prontidão para RPC e as [capacidades negociadas localmente](api_rest_bridge.md#structural-capability-discovery) são verificações independentes. O [relay](../socket/socket_relay_protocol.md#modelo-multi-replica-p1) ainda exige afinidade. Use `X-Hub-Instance-Id` quando disponível para identificar a réplica.

### 3.5 Consultar pedidos de acesso

Endpoint:

- `GET /api/v1/client/me/agent-access-requests`

Regras:

- a listagem retorna os pedidos do `Client` com `status`, `retryCount`, timestamps (`requestedAt`, `createdAt`, `updatedAt`) e `decisionReason` quando houver
- a listagem pode incluir o nome do agente. Aceita `agentId` exato, `status`, `search`, `page` e `pageSize` (1 a 100). A ordenação é por `requestedAt DESC, id DESC`
- `hasAccess` indica a existência do vínculo na leitura da página. Para cadastrar a base, conferir também o agente ativo e a autorização atual da conta
- `retryAfter` informa em ISO 8601 o início da janela de reenvio de um pedido pendente sem vínculo. Nos demais casos é nulo. `canReopen` considera a situação, a ausência de vínculo e a cota. A gravação revalida o pedido e o agente

### 3.6 Governanca do `User` sobre `Client`s

Endpoints:

- `GET /api/v1/me/clients`
- `GET /api/v1/me/clients/{clientId}`
- `PATCH /api/v1/me/clients/{clientId}/status`
- `POST /api/v1/me/clients/{clientId}/registration/approve`
- `POST /api/v1/me/clients/{clientId}/registration/reject`
- `GET /api/v1/me/client-access-requests`
- `POST /api/v1/me/client-access-requests/{requestId}/approve`
- `POST /api/v1/me/client-access-requests/{requestId}/reject`
- `GET /api/v1/me/agents/{agentId}/clients`
- `DELETE /api/v1/me/agents/{agentId}/clients/{clientId}`

Regras:

- o owner (`User`) pode listar e consultar apenas `Clients` sob seu `userId`
- O gestor pode bloquear ou reativar seus Clients conforme as [transições permitidas](user_status.md#client-account-status-clientstatus). O bloqueio revoga os tokens de renovação.
- Para cadastros pendentes, use a aprovação ou a rejeição do cadastro. Para rejeitados, siga o fluxo de nova solicitação.
- `POST /api/v1/me/clients/{clientId}/registration/approve|reject` decide cadastros `pending` do owner autenticado mesmo quando o link publico por email expirou
- o owner possui inbox autenticada para listar pedidos de acesso aos seus agentes e decidir por `requestId`
- `requestId` filtra o pedido exato dentro dos agentes do proprietário atual, antes da contagem e da paginação. A caixa usa `requestedAt DESC, id DESC`. Para decidir, releia por ID mesmo se o pedido apareceu após a centésima posição
- a listagem `GET /api/v1/me/client-access-requests` inclui `clientEmail` e `clientName` do solicitante (alem de `agentName`, `retryCount` e timestamps ISO)
- mutacoes de decisao autenticadas que enviam email (`registration/approve|reject`, `client-access-requests/.../approve|reject`) tem rate limit por `JWT sub` (`REST_ME_CLIENT_DECISION_RATE_LIMIT_*`)
- o owner pode listar quais `Clients` estao aprovados para um agente especifico seu
- o owner pode revogar um acesso aprovado `clientId + agentId` sem alterar ownership do agente; se o pedido estava `approved`, passa a `revoked` com motivo `owner_revoked_access`; sockets `/consumers` so sao derrubados quando o access existia
- o fluxo por token/email continua valido como canal alternativo para approve/reject

## 4) Bloqueio, revogacao e efeito em Socket

- Ao bloquear um User ou Client, o hub solicita a desconexão das sessões afetadas em `/consumers` com `ACCOUNT_BLOCKED`. A [validação da conta](user_status.md#api-behaviour) também protege os novos pedidos.
- Revogar `ClientAgentAccess` interrompe o envio de `client:agent.profile.updated` para o par e força nova autorização. Enquanto a desconexão não se completa, as [verificações por evento](#52-socket) continuam obrigatórias.
- O envio de atualizações de perfil exige Client ativo e acesso efetivo no momento da entrega.

## 5) Regras de autorizacao por principal

O sistema usa `principal_type` no JWT para distinguir sessao de `user` e `client`.

### 5.1 HTTP

- rotas de `client` usam `requireClientAuth` e `requireClientActiveAccount`
- token de `client` nao deve acessar fluxo exclusivo de `user` e vice-versa
- em comandos para agente, autorizacao e por principal:
  - `user` valida por `AgentIdentity`
  - `client` valida por `ClientAgentAccess`
- `admin` pode operar qualquer agente ativo em `POST /agents/commands`, `agents:command` e `relay:conversation.start`
- em leitura HTTP de agentes aprovados do `Client`, a autorizacao tambem e por `ClientAgentAccess`
- endpoints legados de vinculacao manual de `Agent` deixam de fazer parte da regra de negocio

### 5.2 Socket

- namespace `/consumers` aceita roles configuradas em `SOCKET_CONSUMER_ROLES`
- principal autenticado e resolvido pelo JWT
- a autenticacao inicial acontece no handshake, mas conta ativa e autorizacao efetiva tambem sao revalidadas por evento nas operacoes sensiveis do namespace `/consumers`
- `agents:command`, `relay:conversation.start`, `relay:rpc.request`, `agents:stream_pull` e `relay:rpc.stream.pull` autorizam por principal:
  - `user` -> `AgentIdentity`
  - `client` -> `ClientAgentAccess`
- `admin` pode iniciar operacao em qualquer agente ativo
- se a conta do `User` ou do `Client` for bloqueada depois da conexao socket, novas operacoes sensiveis devem falhar imediatamente com erro de autorizacao; permanecer conectado nao preserva permissao operacional
- apos revogacao de `ClientAgentAccess`, novas chamadas `relay:rpc.request` na conversa existente voltam a validar acesso e devem falhar com `AGENT_ACCESS_DENIED`; a conversa pode permanecer aberta ate encerramento explicito/timeout
- apos revogacao de `ClientAgentAccess`, novas chamadas `agents:stream_pull` e `relay:rpc.stream.pull` tambem devem falhar com `AGENT_ACCESS_DENIED`

## 6) Regras de validacao e estado

- `agentId` precisa existir para pedido de acesso
- cadastro de `Client` exige `ownerEmail` valido de um `User` ativo
- conta `Client` em `pending` nao pode autenticar/operar por HTTP nem por socket
- conta `Client` bloqueada nao pode autenticar/operar por HTTP nem por socket
- conta `User` bloqueada nao pode autenticar/operar por HTTP nem por socket
- conta owner (`User`) bloqueada nao pode ser usada para novos cadastros de `Client`
- Estados de [pedido](../../src/domain/entities/client_agent_access_request.entity.ts) incluem `pending`, `approved`, `rejected`, `expired` e `revoked`.
- acesso efetivo para executar comando existe apenas com registro em `ClientAgentAccess`

## 7) Matriz resumida

- ownership de agente: `AgentIdentity` (1 owner por agente)
- nascimento do ownership do agente: `agent-login` + `agent:register`, com bind oficial no `agent:register`
- ownership de client: `Client.userId` (1 owner por client)
- acesso de client ao agente: `ClientAgentAccess` (N:N apos aprovacao)
- pedido de acesso: `ClientAgentAccessRequest`
- decisao por token: `ClientAgentAccessApprovalToken`
- notificacao por email: owner no pedido, client na decisao

## 8) Rotas relacionadas

Consulte o [roteador HTTP](../../src/presentation/http/routes/index.ts) para
os prefixos e o [OpenAPI](api_rest_bridge.md#como-ler-este-documento) para os
parâmetros. Localize a família de rotas pelo papel de quem faz o pedido.

- **Client** — [conta e cadastro](../../src/presentation/http/routes/client_auth.routes.ts), [agentes, pedidos e decisões públicas](../../src/presentation/http/routes/client_agents.routes.ts).
- **Gestor ou proprietário** — [cadastros e caixa de pedidos](../../src/presentation/http/routes/user_clients.routes.ts) e [catálogo próprio](../../src/presentation/http/routes/user_agents.routes.ts).
- **Instalação** — [sequência de recuperação](../runbooks/agent_installation_recovery.md#sequência-para-quem-integra-o-agente).
- **Gestão delegada** — [operações opcionais e limites](management_grants.md).

## Delegação de identidade Client para persona-v2

Contrato aditivo 1.8.0. POST `/api/v1/client-auth/persona-delegations` exige JWT
Client e conta ativa; recebe audience HTTPS canônica (origem sem path/query) e
personaId UUID. Retorna id, clientId, audience, personaId, expiresAt e credencial
opaca uma única vez. Prazo de 30 dias; banco guarda somente SHA-256 da credencial.
POST `/api/v1/client-auth/persona-delegations/verify` usa essa credencial em Bearer
próprio, nunca cookie/JWT, e confere vínculo, expiração, revogação, Client ativo e
época de suas credenciais. Retorna prova de identidade, sem JWT ou senha.
DELETE `/api/v1/client-auth/persona-delegations/:id` exige JWT Client e revoga
somente registro daquele Client; repetição não restaura autoridade.

A credencial prova apenas identidade Client ativa. Não é aceita por `/client-auth/me`,
rotas de agentes ou aprovações. Não concede ClientAgentAccess, policy, treinamento,
capacidade SQL nem aprovação humana. Persona/origem são vínculos opacos do MCP;
o hub não interpreta treinamento. Mudança de senha/época invalida registros antigos.
Credencial/hash não entram na auditoria: criação/revogação persistem metadados na
mesma transação, com papel Client distinto de User. Migration aditiva preserva dados.

O MCP mantém a credencial cifrada e verifica fora de suas transações. Não há
atomicidade distribuída entre essa prova e o commit MCP. Setups exigem também
permissão explícita, CSRF, prazo e nova autenticação humana. Homologação integral,
instalação ChatGPT e demais permissões administrativas continuam pendentes.
Deploy e publicação de imagens permanecem bloqueados.

### Explicit administrative delegation ceilings (contract 1.8.0)

Issuance accepts an explicit `administrative` array: treinar, publicar,
gerenciar_fontes, gerenciar_tokens and gerenciar_integracoes. At least one,
no duplicates or unknown values. Omission and previously persisted delegations
retain only gerenciar_fontes; renew explicitly to expand the ceiling. The proof
returns exactly the persisted selection; verification accepts bindings only.
This is an upper bound for MCP administration, not agent policy, JWT authority,
execution permission or human approval. MCP must intersect its token and OAuth
consent and verify active identity/revocation outside its own local transaction.
The additive Prisma migration preserves existing data; metadata audit records
the selected ceiling without credential content. No automatic deployment.
