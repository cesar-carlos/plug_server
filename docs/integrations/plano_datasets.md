# Plano de Datasets — revisão 6

**Posição em 29/12/2026.** A primeira entrega do backend de leitura está na
`main` do `plug_server`. A homologação completa permanece aberta. Não houve
ativação em produção. Para configurar ou consumir a API, use o
[guia de arquitetura, permissões e rotas](datasets.md).

## O que foi entregue

O planejamento conjunto tem três fases. A coluna da revisão 6 aponta para
a numeração mais detalhada do plano de integração Power BI.

| Fase conjunta | Revisão 6, seção 9 | Situação no servidor |
| --- | --- | --- |
| 1. Diagnóstico em paralelo | 0 e parte da 1 | Concluído para o hub. Em `24e7251` já existiam autenticação, vínculo Client × agente e despacho de RPC. Faltavam catálogo e publicação por integração. |
| 2. Implementação após o driver e o agente | Parte da 1 e fase 2 | Backend concluído. [`59fb51c`](https://github.com/cesar-carlos/plug_server/commit/59fb51cc5ac99b37d82e99765fc6d69c8e480467) adicionou Datasets e REST 2.6.0. [`15e8d24`](https://github.com/cesar-carlos/plug_server/commit/15e8d2450cb2625cbbd8d464c8bfce03cf2b1f37) corrigiu a transição de banco. |
| 3. Homologação ponta a ponta | 3 e 4 | Parcial. A API foi testada com dados sintéticos. Faltam a fonte SQL Anywhere real e a importação pelos consumidores. |

O escopo aprovado cobre o servidor, testes e documentação. O conector Power
Query, o pacote `.mez` e o gateway pertencem à integração externa. Mutações,
planos de escrita e sessões transacionais das fases 5 e 6 não fazem parte de
Datasets. A autorização de produção de [persona-v2](../../contracts/persona-v2-release.json)
permanece independente.

## Contratos entre os projetos

O agente [`58dffeb1`](https://github.com/cesar-carlos/plug_agente/commit/58dffeb19d1d0ea81233b9d2d8d6f8dc9ce787a8)
usa [`odbc_fast` 5.3.1](https://github.com/cesar-carlos/plug_agente/blob/58dffeb19d1d0ea81233b9d2d8d6f8dc9ce787a8/pubspec.lock).
O hub negocia capacidades com a sessão ativa. A versão instalada por si só
não autoriza a leitura.

| Etapa técnica | Resultado verificado no hub |
| --- | --- |
| 1. Leitura protegida | [Paginação protegida](../../tests/unit/application/agent_commands/guarded_pagination.test.ts) obrigatória em Datasets. A bridge genérica mantém o fluxo anterior do PostgreSQL. |
| 2. Descrição e metadados | [Contrato 2.6.0](../api/api_rest_bridge.md#contrato-versionado-do-plug_mcp) informa a descrição parametrizada quando negociada. O schema público do dataset vem do modelo cadastrado. Não executa SQL para listar colunas. |
| 3. Datasets | [Três operações administrativas e cinco de consumo](../../src/presentation/http/routes/datasets.routes.ts). Vendas e Estoque usam modelos fixos reutilizáveis por fonte. Cada canal exige publicação e concessão próprias. |
| 4. Permissões | [Testes de transporte](../../tests/integration/socket.integration.test.ts) preservam `insert` explícito em `client_token.getPolicy` e sua ausência em políticas antigas. As credenciais de Datasets continuam restritas à leitura. |

## Conciliação de Vendas

O [ensaio do servidor](../../tests/integration/datasets.postgres.ts) usa Express,
Socket.IO e Prisma com PostgreSQL descartável. Um agente simulado anuncia
`sybase` e devolve vendas sintéticas da empresa 1, filial 3. O PostgreSQL
persiste as permissões do hub. Esse ensaio não usa o driver SQL Anywhere.

| Verificação | Evidência |
| --- | --- |
| Importação em fonte estável | Páginas de 1.000, 1.000 e 501 linhas. As 2.501 chaves coincidiram com a referência. A soma foi de 2.501.000 centavos (R$ 25.010,00). |
| Limites da página | O período vazio conservou cinco colunas. A leitura de 2.000 linhas terminou na segunda página. |
| Isolamento | Com publicação só para Excel, o Power BI recebeu catálogo vazio. Outra chave MCP sem concessão não leu o detalhe. SQL enviado pelo consumidor, filial proibida e troca de agente foram recusados antes do despacho. |
| Revogação | Retirar a publicação do Power BI bloqueou a próxima página com 403. Após republicar, o cursor antigo retornou 410. Retirar a publicação da API externa durante a fila impediu o envio ao agente. |
| Erros e integridade | Erro RPC retornou 422 e agente desconectado retornou 503. Os [testes unitários](../../tests/unit/application/datasets/) cobrem resposta interrompida sem reenvio, revogação em voo, truncamento, datas, chaves duplicadas e expiração de cursor. |

Separadamente, o hub validou amostras do agente com PostgreSQL e SQL Server,
incluindo `expectedSource`, datas locais à meia-noite e decimais em texto.
As duas amostras finais reproduziram as mesmas chaves e o mesmo total.
Para repetir o teste do hub, siga [migração e validação](datasets.md#migração-e-validação).

## Evidências da revisão

- A [primeira CI](https://github.com/cesar-carlos/plug_server/actions/runs/52391146913)
  parou em `REVIEW_NEW_MIGRATIONS`. O [teste H01/H02](../../tests/integration/management_expand.postgres.mjs)
  passou após a correção, inclusive com escritor ativo. A contração recusa
  uma migração desconhecida e o deploy posterior cria as quatro tabelas.
- A [CI de 15e8d24](https://github.com/cesar-carlos/plug_server/actions/runs/52392488119)
  aprovou os 13 jobs, incluindo os contratos Dart com `main`, `v1.8.5` e `v1.8.6`.
  A suíte principal registrou 3.217 aprovações. Dos 48 casos fora da rodada,
  36 pertencem a etapas separadas e 12 dependem de evidência externa do projeto.
  O teste de Datasets passou em etapa própria.
- Os benchmarks Socket e REST passaram. No registro REST, a
  [medição inicial](https://github.com/cesar-carlos/plug_server/actions/runs/52392488119/job/162060392818)
  foi inconclusiva. A [contraprova no mesmo SHA](https://github.com/cesar-carlos/plug_server/actions/runs/52392488119/job/162067199220)
  passou com o limite de 5% preservado. Esses benchmarks não medem uma carga
  de importação de Datasets.
- [CodeQL](https://github.com/cesar-carlos/plug_server/actions/runs/52392488198)
  passou na revisão final. Os [testes nativos Windows](https://github.com/cesar-carlos/plug_server/actions/runs/52391146965)
  passaram em `59fb51c`. Não houve ensaio com Power BI Desktop ou gateway.

## O que falta para homologar

1. **SQL Anywhere primeiro.** Validar as projeções e regras do ERP com o
   responsável pela fonte. Usar agente real, identidade verificada e credencial
   somente leitura em base autorizada de teste. Repetir a conciliação com
   vendas de outra filial e nas duas bordas do período. Exigir zero linhas
   indevidas e conferir as chaves, além da soma.
2. **Várias fontes e identidades.** Repetir o fluxo com agentes e bancos
   distintos, rotação e expiração de chaves. Durante a suspensão do Power BI,
   comprovar a continuidade do Excel. Verificar os consumidores API e MCP.
3. **Consistência e carga.** Alterar uma venda entre páginas e medir o efeito.
   O cursor não congela os dados. Validar uma fonte estável antes de conciliar
   valores financeiros. Medir tempo, bytes, memória e fila sob concorrência.
4. **Consumidores e operação.** Quando o conector estiver disponível, conferir
   a mesma referência no Desktop e no gateway, inclusive após reinício e falha
   no meio da carga. Preservar a última importação válida. Ensaiar
   [suspensão e reversão](datasets.md#suspensão-e-reversão) antes do piloto.
