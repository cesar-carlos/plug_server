# Recuperar o agentId após reinstalar o plug_agente

Quando uma reinstalação gera outro UUID, recupere o **ID original** para
preservar o perfil e os acessos dos clientes. O erro `409 AGENT_DOCUMENT_CONFLICT`
ao salvar o CPF/CNPJ no cadastro novo é um sinal para conferir o catálogo.
O documento por si só não comprova propriedade. Se o ID já é o correto e só
o conteúdo diverge, siga a [reconciliação do perfil](agent_profile_reconciliation.md).

## Antes de começar

1. Confirme o endereço do hub e a conta proprietária. Use HTTPS fora do
   ambiente local. Anote quais clientes já têm acesso ao agente original em
   `GET /api/v1/me/agents/{agentId}/clients` para conferir depois.
2. Desligue a instalação antiga e impeça sua reconexão automática. Não tente
   substituir uma sessão ativa. Após uma queda, a reserva no PostgreSQL pode
   durar até 60 segundos desde a última renovação.
3. Na nova instalação, configure o banco local e selecione a recuperação na
   configuração WebSocket ou no aviso de conflito de documento. Confira o
   agente ativo, o documento e o perfil antes de confirmar. Se o original não
   estiver na lista do proprietário, interrompa e confira a conta e o hub.

A recuperação não restaura ODBC, credenciais técnicas nem o histórico local
de operações. Confira as permissões e reconcilie operações de resultado
desconhecido antes de voltar a usar o agente. Não reenvie comandos pendentes.

## Sequência para quem integra o agente

1. Autentique o proprietário em `POST /api/v1/auth/login`. Com o token de
   usuário, consulte `GET /api/v1/me/agents` e localize o original em todas as
   páginas. Leia `installationVersion` nesse item. É a versão da credencial,
   independente de `profileVersion` e da versão do aplicativo.
2. Gere um novo `installationId` (UUID v4) e um `installationSecret` aleatório
   de 32 bytes em 64 caracteres hexadecimais minúsculos. Salve o par em cofre
   local por hub e agente, com a versão lida, antes de enviar o pedido.
3. Envie `POST /api/v1/agents/{agentId}/recover-installation` com o **ID
   original** na URL e o token do proprietário. O corpo contém `password` do
   proprietário, `installationId`, `installationSecret` e
   `expectedInstallationVersion` igual à versão lida. Inclua `provisional`
   apenas [quando elegível](#quando-o-provisório-pode-ser-excluído).
4. O HTTP 200 devolve `agentId`, `installationId` e `installationVersion`
   incrementada em um. A versão anterior perde validade. Se a resposta se
   perder, repita o mesmo pedido com o mesmo par e a versão esperada inicial.
   Enquanto esse par e a versão seguinte forem atuais, a repetição retorna o
   mesmo resultado sem outra rotação.
5. Desconecte o provisório. Em `POST /api/v1/auth/agent-login`, use as
   credenciais da conta, o ID original e o novo par, inclusive nos logins
   futuros. Em `/agents`, aguarde `connection:ready` e conclua `agent:register`.
   Confira a sincronização do perfil separadamente.

Agentes na versão de instalação zero continuam com o login anterior. Após a
rotação, um agente antigo sem suporte ao par não consegue entrar nesse ID.
Antes de reverter uma atualização, confira se a versão de destino reconhece
as instalações recuperadas e os IDs retirados. Não zere versões para permitir
um login antigo.

## Quando o provisório pode ser excluído

Não crie um cadastro novo só para recuperar o original. Se a instalação já
gerou um UUID v4 provisório, o primeiro `agent-login` precisa ter enviado
`provisionalSecret` aleatório no mesmo formato do segredo de instalação, mas
independente dele. O hub vincula a prova apenas na criação pelo registro.
Um login posterior não torna um cadastro antigo elegível.

Depois do registro, a renovação em `POST /api/v1/auth/refresh` preserva a
prova apenas se o hash assinado ainda corresponder ao da identidade provisória
do mesmo proprietário. Um token de renovação antigo sem prova não a adquire.
Renovar o token também não restaura uma prova que já perdeu a validade.

Com `supportsProvisionalCleanup: true` no catálogo e a prova da própria
instalação, envie no pedido de recuperação o objeto `provisional` com
`agentId` do provisório e `secret` igual ao seu `provisionalSecret`. Se a
prova faltar, omita o objeto. Nunca registre senhas, provas ou tokens em logs.

O HTTP 200 confirma a rotação. A limpeza ocorre em segundo plano após o
registro do original. No PostgreSQL, a solicitação pode ser consumida uma
única vez dentro de 10 minutos da atualização da identidade. O hub tolera
uma breve demora na liberação da sessão provisória. Se a verificação falhar,
o provisório pode permanecer sem invalidar a recuperação.

Para excluir, o hub exige simultaneamente que o provisório

- pertença ao mesmo proprietário, esteja ativo, com a prova válida, versão
  de instalação zero e sem outra limpeza pendente
- conserve o nome gerado, perfil vazio e versão de perfil zero, sem revisões
  nem registros de idempotência de escrita
- esteja desconectado, sem reserva de sessão, uso de RPC que invalide a prova,
  filas ou operações REST e relay pendentes
- não tenha acessos, solicitações de clientes, diagnósticos de atualização
  ou rastros de latência da ponte.

O pedido local de `agent.getProfile` que o próprio hub agenda no registro
e os reenvios desse mesmo pedido não invalidam a prova. Uma chamada de
cliente, inclusive ao mesmo método, conta como uso. Se a sincronização
gravar um perfil, o cadastro deixa de estar vazio e deve ser preservado.

A transação remove o cadastro e sua identidade, registra o UUID em
`retired_agent_ids` e grava a auditoria. O UUID retirado não pode ser
recriado com credenciais de conta ou tokens antigos.

## Conferir o resultado

| Verificação | Evidência esperada |
| --- | --- |
| Recuperação | Em `audit_events`, `agent.installation.recovered` no ID original com a próxima versão. O log correspondente é `agent_installation_recovered`. |
| Reconexão | O original aparece conectado na instância responsável. Confira o perfil, os mesmos clientes aprovados e uma consulta de saúde sem efeitos. |
| Limpeza | Procure `agent.provisional.retired` no UUID provisório, com `originalAgentId` e `installationVersion` da recuperação. Confira a ausência do provisório em todas as páginas de `GET /api/v1/me/agents`. Diferencie intervenções manuais pela indicação de método na auditoria. |

Se houver apenas o primeiro evento, confira o registro do original, a prova,
o prazo e as dependências. O aviso `agent_provisional_cleanup_failed` indica
uma exceção. A ausência de aviso não confirma exclusão. Preserve cadastros
legados sem prova para análise individual. Não remova vínculos para forçar a
limpeza nem repita a rotação só para tentar excluir o provisório.

| Sintoma | Ação |
| --- | --- |
| HTTP 403 na recuperação | Confira senha, conta e agente ativos e propriedade. Tokens de cliente ou agente não autorizam a recuperação. |
| HTTP 409 `SESSION_ACTIVE` ou Socket.IO `session_active` | Identifique a sessão existente e aguarde sua liberação. |
| HTTP 409 `INSTALLATION_CHANGED` | Recarregue a lista e confirme se outra instalação concluiu a troca antes de prosseguir. |
| `Route not found` | Confira método, prefixo `/api/v1`, proxy e rota publicada no hub de destino. Consulte `/docs.json` quando disponível. |

Referências para manutenção incluem o [serviço de recuperação](../../src/application/services/agent_installation.service.ts),
as [verificações transacionais](../../src/infrastructure/repositories/prisma_agent_installation.repository.ts)
e os testes de [dependências](../../tests/integration/agent_installation.integration.test.ts)
e de [registro, sincronização e renovação](../../tests/integration/agent_session_policy.integration.test.ts).
