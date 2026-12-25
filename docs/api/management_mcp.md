# Projeção de gestão para o plug_mcp

[Contrato](../../contracts/plug-mcp-management-v1.json) gerado por
`npm run contract:management:generate`. Valide a projeção com
`npm run contract:management:check`. A [execução](api_rest_bridge.md#contrato-versionado-do-plug_mcp)
tem contrato e verificação próprios.

## Versões e prefixos

| Superfície          | Arquivo                                                    | Prefixo                             | Ativação                              |
| ------------------- | ---------------------------------------------------------- | ----------------------------------- | ------------------------------------- |
| Execução Client     | `contracts/plug-mcp-rest-v2.json` (2.4.0)                  | `/api/v1`                           | Versão local com extensões negociadas |
| Gestão (projeção)   | `contracts/plug-mcp-management-v1.json` (0.1.0 provisório) | `/api/v1` + propostas `/management` | Ativação explícita por ambiente       |
| Console MCP Cliente | —                                                          | `/api/admin`                        | Sessão Client existente               |
| Console MCP Gestão  | —                                                          | `/api/gestao`                       | M02; P00 só nomeia a rota             |
| MCP gestão          | —                                                          | `/mcp/gestao`, escopo `se7e:gestao` | M06                                   |

O recorte REST 2.4.0 inclui [ações e lotes protegidos](api_rest_bridge.md#proteções-de-ações-e-lotes-na-versão-230). O inventário V01 descreve as operações OpenAPI e os métodos RPC com a gestão desativada. A presença de uma rota na lista de propostas não garante sua ativação. A opção documentada em [concessões HTTP](management_grants.md) habilita as coleções Client e User e as leituras e solicitações de acesso delegadas. As demais rotas propostas permanecem ausentes.

## Compatibilidade com o cliente anterior

- `npm run contract:check` permanece no gerador de execução.
- Campos públicos do recorte 2.4.0 não mudam por este arquivo.
- Cliente MCP antigo continua autenticando como Client nas rotas já recortadas.
- Gestão User não usa o adapter de execução nem encaminha SQL.

## Primeira onda

H01, M01, M02, W01, W02 e Q01 reutilizam login, refresh, logout e perfil já montados (`/client-auth/*` e `/auth/*`). Extensões HTTP novas pertencem a H02 e H03.

## Decisões por rodada

H016, H017, H059 e H060 aceitam o par `attemptId` (UUID) e `expectedRevision` (inteiro positivo), com `publicRef` opcional da mesma rodada. A caixa do proprietário e a lista do Client devolvem `id`, `publicRef`, `revision` e `roundId`. Obter esses valores da listagem atual. Uma tentativa parcial é inválida. Revisão divergente ou reutilização de uma tentativa válida exige consultar o estado sem repetir a operação. O token público continua obrigatório nos links e a sessão do proprietário na caixa. O fluxo anterior sem prova de revisão exige a referência válida da rodada ou o token público vigente.

O papel do administrador é consultado na conta ativa. O escopo pessoal do catálogo preserva as restrições de propriedade. A prova de gestão não é uma credencial para consultas no banco. A migração `20261223101000_management_active_proof` recusa provas ativas duplicadas entre contas. Corrigir duplicidades antes da migração, sem remover concessões automaticamente.

Para atualizar uma instalação existente, siga a [expansão em fases](management_migrations.md).

A migração `20261223102000_management_issue_context` vincula tentativa de emissão, conteúdo, versão do vínculo e data da credencial à concessão. Uma segunda réplica encontra a mesma tentativa sem recuperar o segredo. Linhas anteriores sem contexto persistido não autorizam o uso delegado.

## Evidência pendente por caso

O [registro de pendências de gestão](../../scripts/management-skip-evidence.json) liga cada teste ignorado ao arquivo, nome completo, tarefa responsável e verificação que falta. A auditoria usa correspondência exata e rejeita duplicatas, testes novos e marcações TODO. A opção `--require-all` continua recusando qualquer teste ignorado. Uma pendência registrada não comprova o requisito nem libera o respectivo gate. Quando a execução passar a ser obrigatória na suíte padrão, remova a entrada correspondente.

Consulte o [escopo de Q01](../gestao-q01-harness.md) para as réplicas HTTP,
[o ensaio I02](gestao-i02-isolated.md) para decisões por rodada e
[o inventário I03](../gestao-i03.md) para as lacunas de integração.
