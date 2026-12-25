# plug_server

O hub conecta aplicações ao `plug_agente` por REST e Socket.IO. O agente abre a
conexão em `/agents` e executa os comandos localmente. O servidor autentica as
partes, verifica o acesso e encaminha as mensagens JSON-RPC.

[Documentação](docs/README.md) · [Implementações por tarefa](docs/implementacoes.md) · [Arquitetura e canais](docs/PROJECT_OVERVIEW.md) · [Regras do projeto](AGENTS.md)

## Executar localmente

Use a versão do Node.js indicada em [`.nvmrc`](.nvmrc), com npm e um PostgreSQL
de desenvolvimento. Confira a versão ativa com `node --version`. Se você
já usava outra versão, siga o [guia de atualização do Node](docs/configuration.md#atualizar-o-node-do-servidor).

1. Copie [`.env.example`](.env.example) para `.env` se o arquivo ainda não existir.
   No PowerShell, use `if (!(Test-Path .env)) { Copy-Item .env.example .env }`.
2. Confira `DATABASE_URL` antes de aplicar migrações. Aponte para um banco local
   exclusivo do projeto. Defina segredos distintos para `JWT_ACCESS_SECRET` e
   `JWT_REFRESH_SECRET`. Para desenvolver sem enviar e-mails, configure
   `CONTAINER_EMAIL_SENDER_MODE=noop`. Veja o [guia de configuração](docs/configuration.md).
3. Para uma **base local vazia**, execute os comandos abaixo. Se já houver dados,
   confira o histórico e siga a [escolha do caminho de migração](docs/api/management_migrations.md#escolher-o-caminho)
   antes de atualizar o banco ou iniciar a nova versão.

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
| Recuperar o ID após reinstalação | [Recuperação e limpeza do provisório](docs/runbooks/agent_installation_recovery.md) |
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
| `npm run check:image-pins` | Versões e hashes das imagens de Node, PostgreSQL e Redis. Requer `python3` |
| `npm run lint` e `npm run typecheck` | ESLint e tipos TypeScript |
| `npm test` | Suíte padrão do Vitest, sem E2E |
| `npm run test:access-flow` | Solicitação, aprovação e consulta de acesso |
| `npm run contract:check` e `npm run test:contract` | [Contrato REST do MCP](docs/api/api_rest_bridge.md#contrato-versionado-do-plug_mcp) e testes de contrato |
| `npm run contract:management:check` | [Projeção de gestão do MCP](docs/api/management_mcp.md), separada do contrato de execução |
| `npm run build` | Compilação local para `dist/` |

O Vitest usa [vitest.config.mjs](vitest.config.mjs) por padrão. As configurações
das suítes específicas ficam em [tests/config/](tests/config/). Para salvar logs
de execuções locais, use `tmp/logs/`. O TypeScript grava o cache em `tmp/cache/`.

Para executar `npm run test:e2e`, use um banco isolado em `DATABASE_URL` e
`E2E_TESTS_ENABLED=true`. A suíte inclui o [fluxo de aprovação por link público](tests/e2e/flows/client_access_public_token.e2e.test.ts).
Com a opção desativada, o comando pode terminar com código zero sem executar testes.

## Revisões, correções e evidências

Consulte a [governança](.cursor/rules/governance.mdc) para definir o alcance
da verificação e as [regras de testes](.cursor/rules/testing.mdc) para registrar
a falha original, a correção e os testes executados ou pendentes.
Para medir desempenho, siga as [regras de medição](.cursor/rules/performance.mdc)
e o [guia de carga](docs/performance/load_testing.md).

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
com `ready: false`.

A versão local e da CI é a de [`.nvmrc`](.nvmrc). O aceite coordenado de
persona-v2 ainda exige Node 24 na [governança](.cursor/rules/governance.mdc).
A [exceção de 24/10/2026](docs/decisions/2026-10-24-server-only-dependency-release.md)
se encerrou com aquela atualização. Cada nova candidata exige validação e
autorização próprias. Confira as [restrições de rollback](docs/api/management_migrations.md#garantias-e-retorno)
antes de trocar os processos de uma instalação existente.

## Acesso de clientes em produção

Mantenha a mesma versão da API em todos os nós. O banco configurado em
`DATABASE_URL` deve aceitar transações interativas do Prisma. Confira também
o modo do pool de conexões, se houver, e as orientações em [`.env.example`](.env.example).

Se a aprovação ou recusa de acesso retornar `503`, procure os eventos
`client_agent_access_txn_failed` e `client_agent_access_txn_prisma_error`
nos [logs estruturados](docs/observability/observability.md).
