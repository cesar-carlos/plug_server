# Projeção de gestão para o plug_mcp

[Contrato](../../contracts/plug-mcp-management-v1.json) gerado por
`npm run contract:management:generate`. Valide a projeção com
`npm run contract:management:check`. A [execução](api_rest_bridge.md#contrato-versionado-do-plug_mcp)
tem contrato e verificação próprios.

## Versões e prefixos

| Superfície          | Arquivo                                                    | Prefixo                             | Ativação                              |
| ------------------- | ---------------------------------------------------------- | ----------------------------------- | ------------------------------------- |
| Execução Client     | `contracts/plug-mcp-rest-v2.json` (2.7.0)                  | `/api/v1`                           | Versão local com extensões negociadas |
| Gestão (projeção)   | `contracts/plug-mcp-management-v1.json` (0.1.0 provisório) | `/api/v1` + propostas `/management` | Ativação explícita por ambiente       |
| Console MCP Cliente | —                                                          | `/api/admin`                        | Sessão Client existente               |
| Console MCP Gestão  | —                                                          | `/api/gestao`                       | M02; P00 só nomeia a rota             |
| MCP gestão          | —                                                          | `/mcp/gestao`, escopo `se7e:gestao` | M06                                   |

O recorte REST 2.7.0 inclui [consultas protegidas](api_rest_bridge.md#consultas-protegidas) e mantém [ações e lotes protegidos](api_rest_bridge.md#proteções-de-ações-e-lotes-na-versão-230). O inventário V01 descreve as operações OpenAPI e os métodos RPC com a gestão desativada. A presença de uma rota na lista de propostas não garante sua ativação. A opção documentada em [concessões HTTP](management_grants.md) habilita as coleções Client e User e as leituras e solicitações de acesso delegadas. As demais rotas propostas permanecem ausentes.

Os [Datasets de leitura](../integrations/datasets.md) têm autorização própria por credencial de servidor MCP. Suas rotas aparecem no inventário OpenAPI e ficam fora do recorte de execução Client.

## Compatibilidade com o cliente anterior

- `npm run contract:check` permanece no gerador de execução.
- O inventário de gestão preserva os campos públicos do recorte de execução 2.7.0.
- Cliente MCP antigo continua autenticando como Client nas rotas já recortadas.
- Gestão User não usa o adapter de execução nem encaminha SQL.

## Primeira onda

H01, M01, M02, W01, W02 e Q01 reutilizam login, refresh, logout e perfil já montados (`/client-auth/*` e `/auth/*`). Extensões HTTP novas pertencem a H02 e H03.

## Pedidos de acesso no console

As extensões REST de gestão estão no contrato provisório. Atualize o Hub antes do console. Mantenha os perfis Client e proprietário separados.

| Operação | Uso pelo console                                                                                                             |
| -------- | ---------------------------------------------------------------------------------------------------------------------------- |
| H003     | Primeiro pedido com `agentIds` e `firstOnly: true`. Um pedido existente sem vínculo exige releitura.                         |
| H004     | Consulta por `agentId` na conta autenticada. A resposta inclui `hasAccess`, `canReopen` e `retryAfter`.                      |
| H005     | Reenvio ou reabertura com `agentId`, `action`, `expectedRevision` e `expectedStatus`. Uma divergência interrompe a operação. |
| H015     | Consulta por `requestId` na caixa do proprietário atual antes de H016 ou H017.                                               |

As duas listas usam páginas a partir de 1, até 100 itens por página, e desempate por ID. Uma falha de leitura não prova ausência de vínculo. Consulte as [regras de acesso](client_agent_business_rules.md#35-consultar-pedidos-de-acesso).

## Decisões por rodada

H016, H017, H059 e H060 aceitam o par `attemptId` (UUID) e `expectedRevision` (inteiro positivo), com `publicRef` opcional da mesma rodada. A caixa do proprietário e a lista do Client devolvem `id`, `publicRef`, `revision` e `roundId`. Obter esses valores da listagem atual. Uma tentativa parcial é inválida. Revisão divergente ou reutilização de uma tentativa válida exige consultar o estado sem repetir a operação. O token público continua obrigatório nos links e a sessão do proprietário na caixa. O fluxo anterior sem prova de revisão exige a referência válida da rodada ou o token público vigente.

O papel do administrador é consultado na conta ativa. O escopo pessoal do catálogo preserva as restrições de propriedade. A prova de gestão não é uma credencial para consultas no banco. A migração `20261223101000_management_active_proof` recusa provas ativas duplicadas entre contas. Corrigir duplicidades antes da migração, sem remover concessões automaticamente.

Para atualizar uma instalação existente, siga a [expansão em fases](management_migrations.md).

A migração `20261223102000_management_issue_context` vincula tentativa de emissão, conteúdo, versão do vínculo e data da credencial à concessão. Uma segunda réplica encontra a mesma tentativa sem recuperar o segredo. Linhas anteriores sem contexto persistido não autorizam o uso delegado.

## Evidência pendente por caso

O [manifesto](../../scripts/management-skip-evidence.json) distingue provas obrigatórias
na suíte completa (`required`), a execução isolada de Q01 e os casos que exigem
infraestrutura externa (`cases`). Cada referência usa arquivo e nome completo.
As [outras etapas](../../scripts/separate-test-stages.json) também autorizam apenas
casos exatos. Uma etapa prevista ainda precisa executar seus testes.

A [CI](../../.github/workflows/ci.yml) verifica a revisão do checkout, gera relatórios
novos e preserva os JSON da suíte, de Q01 e das quatro etapas de infraestrutura no artefato `test-suite-results`. O
[registro do Vitest](../../tests/setup/vitest.hub_evidence.ts) grava a revisão, a execução,
a tentativa, o job e a etapa nas asserções executadas. No mesmo checkout e job, use

```sh
node scripts/check-test-skips.mjs tmp/test-results.json --verify-management tmp/q01-results.json
node --test scripts/check-test-skips.test.mjs
```

A [auditoria](../../scripts/check-test-skips.mjs) exige os casos obrigatórios uma vez em
`full` e a única prova de Q01 em `q01`. Falhas, relatórios vazios, contagens
incoerentes, duplicatas de evidência, origens divergentes e casos ignorados
sem registro interrompem a CI. A opção `--require-all` recusa qualquer salto.
Com `admin`, `recovery`, `projections` ou `chaos` também exige os arquivos,
os casos delegados e a origem da etapa. A auditoria simples de um relatório
parcial não atesta a execução completa.

Para retirar uma pendência, substitua o marcador pela verificação executável
correspondente e atualize o manifesto e os controles negativos. Socket sintético,
provedor simulado e banco de controle local não comprovam execução no agente Dart,
entrega Web Push, instalação Windows, motores de clientes ou atualização e retorno
com imagens da CI. Os critérios de aceite permanecem independentes.

Consulte o [escopo de Q01](../gestao-q01-harness.md) para as réplicas HTTP,
[o ensaio I02](gestao-i02-isolated.md) para decisões por rodada e
[o inventário I03](../gestao-i03.md) para as lacunas de integração.
