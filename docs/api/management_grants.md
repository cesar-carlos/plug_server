# Concessões HTTP de gestão H03

As nove operações opcionais usam o prefixo `/api/v1`. A implantação padrão mantém as rotas ausentes. Ative no hub apenas depois das migrações do PostgreSQL e do cadastro das origens do backend MCP.

```dotenv
MCP_MANAGEMENT_ENABLED=true
MCP_MANAGEMENT_ORIGINS=https://mcp.example.test,https://second.example.test
```

A inicialização recusa a ativação sem origens HTTPS canônicas. A lista não admite curingas, caminho, barra final, credenciais ou parâmetros. Toda chamada exige `X-MCP-Origin` correspondente a uma entrada exata. Se houver `Origin`, os valores precisam coincidir. A origem identifica o destinatário da concessão. Sozinha ela não autentica o remetente. O transporte exige TLS e o consumidor deve impedir que o usuário escolha o destino. Nunca registrar `Authorization`, corpos, credenciais ou respostas de emissão no proxy ou no aplicativo.

## Gestão humana

Use a sessão JWT do titular no cabeçalho `Authorization: Bearer …`. A coleção Client é `/client-auth/management-grants`. A coleção User é `/auth/management-grants`. O hub determina o principal pela sessão ativa. Um token Agent ou uma prova delegada não podem emitir, revogar ou aprovar.

| Operação nas duas coleções | Resultado                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST                       | 201 com `{grantId, proof, grant}` uma única vez. Repetição do mesmo conteúdo e tentativa retorna 200 com `proof` vazio. Mudança de conteúdo retorna conflito. |
| GET                        | 200 com `{items}` da identidade e origem atuais. Cada item segue `H03VinculoGrantV1`, sem segredo.                                                            |
| DELETE /{id}               | 204 para a própria concessão. Conta ou origem diferente recebe 404.                                                                                           |

Exemplo sintético de POST para uma conta Client. Substitua os IDs e escolha uma data futura.

```json
{
  "attemptId": "edcf873f-77f6-4278-a49a-fe0004d0fb7e",
  "profile": "client",
  "personaId": "cebb6271-eadb-4584-9120-43e370e6b913",
  "agentIds": ["f33ca6a9-837f-4041-8f9a-f398b5b42325"],
  "actions": ["consultar"],
  "bindingRevision": 1,
  "expiresAt": "2030-01-01T00:00:00.000Z"
}
```

O perfil `client` exige persona. As ações possíveis são `consultar`, `primeiro_pedido_selecionados`, `primeiro_pedido_novo_id`, `reenviar` e `reabrir`. Para User, informe `personaId: null` e perfil `owner` ou `admin`. Ambos aceitam `consultar` e `preparar_decisao`. O papel Admin é conferido na conta atual. O servidor exige uma ação ou mais, revisão positiva e no máximo 100 agentes distintos. Lista vazia não concede leitura de agentes. A permissão de preparação nunca autoriza decidir.

O MCP deve cifrar a prova opaca assim que a recebe. O hub persiste o hash, a tentativa, o conteúdo vinculado por hash, a revisão do vínculo e o instante das credenciais. A validação após reinício consulta esse estado. O segredo não é recuperável pela lista.

## Leitura delegada

Use `Authorization: Bearer mgv1_…`, `X-MCP-Origin` e `X-MCP-Grant-Id`. Em concessões Client inclua também `X-MCP-Persona-Id`. O MCP deve aplicar a interseção de token, consentimento e vínculo antes da chamada. A leitura do hub exige `consultar` e revalida a prova, a origem, a identidade, a autoridade, o prazo e a revogação antes da entrega.

- `GET /management/agents` lista agentes ativos com `agentId` e `name`. Client vê somente vínculos aprovados. Owner vê agentes próprios. Admin continua limitado aos IDs explicitamente concedidos.
- `GET /management/access-requests` retorna `requestId`, `agentId`, `clientId`, `estado`, `roundId` e `revision`. O escopo é a conta Client ou a caixa do proprietário, inclusive para Admin.

Em ambas as leituras o cabeçalho opcional `X-MCP-Agent-Ids` restringe a seleção antes de contar e paginar. Use de 1 a 100 UUIDs distintos já concedidos, separados por vírgula sem espaços. O Hub recusa a lista inteira com 403 se houver agente fora da concessão ou valor inválido. Omitir o cabeçalho preserva a seleção da concessão.

Em `GET /management/access-requests`, o proprietário pode usar `X-MCP-Review-Request` com o UUID de um pedido. A consulta exige as duas permissões `consultar` e `preparar_decisao`. Retorna apenas a rodada pendente desse pedido dentro da seleção vigente, marcada com `reviewAllowed: true`, ou lista vazia. Não realiza decisão. A confirmação permanece no navegador autenticado do proprietário.

A resposta é `{items, total, offset, limit}`. Filtros são aplicados antes de contar e paginar. Só são aceitos `offset` não negativo e `limit` de 1 a 100, com padrões 0 e 25. Não são aceitas ações de decisão com prova delegada. As decisões humanas permanecem nas [rotas por rodada](management_mcp.md#decisões-por-rodada).

## Pedidos delegados

`POST /management/access-requests` usa os mesmos cabeçalhos da leitura Client. A conta é derivada da concessão. Envie um único agente por tentativa, com `agentId` e `attemptId` em UUID e uma `action` explicitamente concedida.

| Ação                           | Estado e escopo exigidos                                            |
| ------------------------------ | ------------------------------------------------------------------- |
| `primeiro_pedido_selecionados` | Agente selecionado, sem pedido ou acesso anterior vigente           |
| `primeiro_pedido_novo_id`      | Agente fora dos selecionados, sem pedido ou acesso anterior vigente |
| `reenviar`                     | Agente selecionado, pedido pendente                                 |
| `reabrir`                      | Agente selecionado, pedido recusado, expirado ou revogado           |

Somente as duas últimas ações exigem também `requestId` (UUID) e `expectedRevision` (inteiro positivo). O reenvio efetivo incrementa a revisão, mantendo a rodada. A reabertura cria outra rodada e respeita o limite de tentativas. O primeiro pedido por ID novo não inclui o agente na seleção para leitura ou reenvio. A aprovação continua humana.

O retorno HTTP 200 contém `{attemptId, agentId, estado, replayed}`. O estado é `pending` quando o pedido foi gravado ou `debounced` durante o intervalo de reenvio. O hub reserva a tentativa antes do efeito. Repetir a mesma tentativa retorna `lost_response` e `replayed: true`, inclusive se a primeira execução falhou após a reserva. Confira o estado com acesso autorizado antes de qualquer nova iniciativa. O hub não envia outro e-mail no replay. Conteúdo alterado, pedido indisponível ou revisão divergente retornam 409. Ação ou agente fora da concessão retornam 403. Nenhuma resposta entrega o token de aprovação.

### Conferir uma tentativa ou aprovação

Em `GET /management/access-requests?offset=0&limit=1`, para conferir o primeiro pedido a um ID novo, envie `X-MCP-Attempt-Id` com a tentativa original e `X-MCP-Agent-Ids` com apenas o agente solicitado. A concessão Client deve continuar autorizada a pedir IDs novos. O hash vincula comando, conta e concessão. O identificador reservado no servidor precisa corresponder ao pedido persistido na primeira rodada. A resposta contém somente `requestId`, `agentId` e `estado`. Ausência, rodada substituída ou tentativa sem correspondência são inconclusivas. Nunca repetir o pedido automaticamente.

Para validar uma referência no cadastro de fonte, use `GET /management/access-requests?offset=0&limit=1` com `X-MCP-Approved-Request` (UUID do pedido) e `X-MCP-Agent-Ids` (agente único). Exige prova Client com `consultar`, persona e agente selecionado. Somente o pedido atual aprovado, com agente ativo e acesso vigente, retorna `approvedActive: true` junto dos identificadores de conta, agente, pedido, rodada e revisão. A leitura não reserva acesso, não aceita cabeçalhos de tentativa ou revisão de proprietário e não cobre IDs novos fora da seleção.

## Clientes e vínculos do proprietário

Com a gestão habilitada, o perfil `owner` pode receber `consultar_clientes` ou `consultar_vinculos` junto com `consultar`. As novas permissões são explícitas. Concessões antigas, de persona ou de administração global não acessam esta projeção.

Use `GET /management/owner-clients` com os cabeçalhos da prova H03 e os parâmetros de paginação acima. A resposta contém `items`, `offset` e `limit`. Cada item expõe `clientId`, `status` e `version`. Os vínculos também informam `agentId`. Para uma leitura individual, envie `offset=0&limit=1`.

| kind    | Permissão          | Filtro                                                     |
| ------- | ------------------ | ---------------------------------------------------------- |
| clients | consultar_clientes | Cadastros do gestor, mesmo sem agentes                     |
| client  | consultar_clientes | clientId do cadastro próprio                               |
| links   | consultar_vinculos | agentId próprio incluído na concessão e em X-MCP-Agent-Ids |
| link    | consultar_vinculos | Mesmo agente e clientId vinculado                          |

A prova delegada só permite leitura. O navegador usa a sessão do proprietário e o MCP encaminha `X-MCP-Expected-Version` ao confirmar uma proposta nas rotas de aprovação, recusa, status do cadastro ou revogação de vínculo. A versão do cadastro combina a revisão de autoridade e o instante de atualização em milissegundos, separados por ponto. Para o vínculo, a versão é a data ISO da aprovação. Uma divergência impede a gravação. Confira o estado antes de qualquer nova decisão.

## Teste

Execute `npx vitest run tests/integration/management_surface.integration.test.ts`
com dados descartáveis. A suíte ativa a configuração somente em seu processo
isolado. Confira o [contrato tipado](../../src/application/management/h03_contract.v1.ts)
e os [validadores](../../src/presentation/http/validators/management.validator.ts).
O inventário padrão continua representando a superfície com a opção desligada.
