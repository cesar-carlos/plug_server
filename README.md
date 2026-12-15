# plug_server

O hub conecta aplicações ao `plug_agente` por REST e Socket.IO. O agente abre a
conexão em `/agents` e executa os comandos localmente. O servidor autentica as
partes, verifica o acesso e encaminha as mensagens JSON-RPC.

[Índice da documentação](docs/README.md) · [Arquitetura e canais](docs/PROJECT_OVERVIEW.md) · [Histórico](CHANGELOG.md) · [Regras do projeto](AGENTS.md)

## Executar localmente

Use Node.js **24.21.0**, versão de [`.nvmrc`](.nvmrc) usada pela CI, npm e
um PostgreSQL de desenvolvimento. Execute os comandos na raiz do projeto.

1. Copie [`.env.example`](.env.example) para `.env` se o arquivo ainda não existir.
   No PowerShell, use `if (!(Test-Path .env)) { Copy-Item .env.example .env }`.
2. Confira `DATABASE_URL` antes de aplicar migrações. Aponte para um banco local
   exclusivo do projeto. Defina segredos distintos para `JWT_ACCESS_SECRET` e
   `JWT_REFRESH_SECRET`. Para desenvolver sem enviar e-mails, configure
   `CONTAINER_EMAIL_SENDER_MODE=noop`. Veja o [guia de configuração](docs/configuration.md).
3. Com o PostgreSQL disponível, instale as dependências, gere o cliente Prisma,
   aplique as migrações existentes e inicie o servidor.

```sh
npm ci
npm run db:generate
npm run db:migrate:deploy
npm run dev
```

Com `PORT=3000`, abra [health/live](http://localhost:3000/api/v1/health/live)
para verificar o processo e [health/ready](http://localhost:3000/api/v1/health/ready)
para conferir se pode receber tráfego. Se a segunda rota retornar `503`,
verifique os diagnósticos da resposta, a conexão e `npm run db:migrate:status`.

## Integrar uma aplicação

| Necessidade | Ponto de entrada |
| --- | --- |
| Solicitar e aprovar acesso ao agente | [Regras de User, Client e Agent](docs/api/client_agent_business_rules.md) |
| Receber o resultado em um único JSON | [POST /api/v1/agents/commands](docs/api/api_rest_bridge.md) |
| Consumir resultados em partes e controlar o ritmo de leitura | [Relay em /consumers](docs/socket/socket_relay_protocol.md) |
| Conectar um agente ao hub | [Guia do plug_agente](docs/plug_agente/README.md) |

Com `SWAGGER_ENABLED=true`, consulte o [Swagger UI](http://localhost:3000/docs/)
ou importe [openapi.json](http://localhost:3000/openapi.json). A rota
`/docs.json` entrega o mesmo documento. O prefixo da API é `/api/v1`.

## Verificações de desenvolvimento

| Comando | O que verifica |
| --- | --- |
| `npm run lint` e `npm run typecheck` | ESLint e tipos TypeScript |
| `npm test` | Suíte padrão do Vitest, sem E2E |
| `npm run test:access-flow` | Solicitação, aprovação e consulta de acesso |
| `npm run contract:check` e `npm run test:contract` | [Contrato REST do MCP](docs/api/api_rest_bridge.md#contrato-versionado-do-plug_mcp) e testes de contrato |
| `npm run build` | Compilação local para `dist/` |

Para executar `npm run test:e2e`, use um banco isolado em `DATABASE_URL` e
`E2E_TESTS_ENABLED=true`. Com a opção desativada, o comando pode terminar com
código zero sem executar a suíte.

## Revisões, correções e evidências

As exigências são mantidas em [testing.mdc](.cursor/rules/testing.mdc),
[performance.mdc](.cursor/rules/performance.mdc) e
[governance.mdc](.cursor/rules/governance.mdc). Para aplicar essas regras:

1. Identifique o comportamento ou risco revisado e os testes que o exercitam.
   Em correções de bugs, execute o teste de regressão no comportamento defeituoso
   e confirme a falha esperada; depois confirme que passa com a correção.
2. Execute os testes afetados. Use integração ou transporte quando mocks
   esconderiam a falha e confira REST e Socket quando ambos forem afetados.
   Melhorias e refatorações podem aproveitar testes existentes se eles comprovarem
   os resultados e invariantes relevantes.
3. Execute lint, tipos e suíte completa conforme o alcance definido na governança.
   Registre falhas, testes ignorados e bloqueios; um comando que termina sem
   executar a suíte não comprova validação, inclusive no E2E opcional acima.
4. Para alegações de desempenho, siga o [guia de carga](docs/performance/load_testing.md)
   e compare baseline e candidata sem alterar limites de aceite.

Na entrega, relacione cada correção ou melhoria ao arquivo/caso de teste,
comandos executados e resultados. Para bugs, registre a evidência de falha antes
e sucesso depois; para desempenho, inclua revisões, ambiente, repetições e
medidas por cenário. Não inclua credenciais ou payloads sensíveis nos registros.
Revisões sem mudanças podem usar cobertura existente; alterações apenas de
documentação exigem conferir consistência, referências e formatação, sem
alegar validação de runtime.

## Histórico e publicação

`npm run changelog:check` confere as versões do pacote e do lockfile, as datas,
a ordem das versões, o status e as notas do [histórico](CHANGELOG.md).
Antes de publicar, mova as mudanças de `Unreleased` para a versão revisada,
atualize os dois arquivos de pacote e registre `Status: prepared`.
A versão 1.0.0 é um registro histórico reconstruído a partir do Git.
O contrato REST e o perfil do agente têm versões próprias.

`npm run release:check` exige `Unreleased` vazio e verifica a aceitação
persona-v2 antes de prosseguir para imagens, formatação, lint, tipos,
contratos, testes e build. **O build Docker de produção e a publicação
persona-v2 continuam bloqueados** pelo [manifesto](contracts/persona-v2-release.json)
com `ready: false`. Consulte as [decisões de publicação](docs/README.md#decisões-de-publicação-e-segurança).

## Client-access e base de dados (produção)

- Manter a **mesma versão** da API em todos os nós.
- Configurar `DATABASE_URL` para transações interativas do Prisma (poolers tipo PgBouncer em modo inadequado podem falhar nas operações atómicas de aprovação/recusa).
- Em falhas ao aprovar ou recusar, a API pode responder **503**; consultar logs estruturados `client_agent_access_txn_failed` e `client_agent_access_txn_prisma_error` (ver também [docs/observability/observability.md](./docs/observability/observability.md)).
- Detalhes adicionais em `.env.example` junto a `DATABASE_URL`.
- Para regressão E2E opcional do link público (review HTML + POST approve), ativar `E2E_TESTS_ENABLED=true` e correr `npm run test:e2e` (ficheiro `tests/e2e/flows/client_access_public_token.e2e.test.ts`).
