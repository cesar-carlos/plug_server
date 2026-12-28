# Datasets do plug_server

## Escopo e arquitetura

A revisão 6 orienta esta primeira entrega de leitura. A análise de `24e7251`
encontrou a autorização de Client em `client_agent_accesses`, o administrador
em `requirePrincipalAuthAndFreshActiveAccount` e a bridge genérica
em `executeAuthorizedAgentCommand`. Faltavam o catálogo de leituras aprovadas
e a publicação por integração. O contrato local 2.6.0 acrescenta essa API
ao processo Express existente, com o mesmo Prisma e o mesmo PostgreSQL do hub.
A montagem HTTP e a descrição OpenAPI independem de ativação.

```text
Admin com JWT ──> /admin/datasets ──> Prisma ──> definições, publicações, chaves, concessões, auditoria
                                            ↑
API externa, Power BI, Excel, servidores MCP │
  └─ Authorization: Dataset … ──> /datasets ─┘
      └─ leitura aprovada ──> fila local ──> revalidar acesso e sessão
          └─ sql.execute individual ──> plug_agente ──> fonte do cliente
              └─ página validada ──> revalidar acesso ──> HTTP
```

O hub não abre conexão ODBC, não armazena vendas e não mantém uma transação
central durante a espera. O agente valida origem, token, política e proteções
do banco. O conector Power Query, o servidor MCP consumidor, as permissões de
escrita e as sessões transacionais ficam fora desta entrega. Nenhum RPC novo.

| Onde procurar | Responsabilidade |
| --- | --- |
| [Rotas](../../src/presentation/http/routes/datasets.routes.ts), [validação](../../src/presentation/http/validators/datasets.validator.ts) e [OpenAPI](../../src/presentation/docs/swagger/dataset_paths.ts) | Contratos HTTP, identidade e limites |
| [Porta](../../src/domain/ports/dataset.port.ts) e [administração](../../src/application/datasets/dataset_admin.ts) | Canais e credenciais de leitura |
| [Prisma](../../src/infrastructure/repositories/prisma_dataset.repository.ts) e [migração](../../prisma/migrations/20261228163000_dataset_catalog/migration.sql) | Revogação, revisão, auditoria e persistência |
| [Composição](../../src/shared/di/datasets.ts) e [despacho](../../src/presentation/socket/hub/relay/rpc_bridge_dispatch_command.ts) | Configuração, proprietário, sessão e verificação após fila |
| [Modelos](../../src/application/datasets/dataset_templates.ts), [leitura](../../src/application/datasets/dataset_reader.ts) e [cursores](../../src/application/datasets/dataset_cursors.ts) | Consulta fixa, resposta e continuidade |

## Segurança e fontes

Por padrão `DATASET_READ_TOKENS_JSON=[]` mantém o módulo indisponível (503).
A persistência precisa ser Prisma. Injete no ambiente protegido um array de
objetos com `agentId`, `clientId`, `ownerId`, `identityHash` e `token`. Os três
IDs são UUIDs. O hash contém 64 dígitos hexadecimais minúsculos. A combinação
agente, Client e fonte seleciona um token exclusivo de leitura. Repetições de
identidade ou token impedem a inicialização. Rotação da configuração requer
recarga do processo. A revogação de uma publicação, chave ou concessão é
consultada diretamente no banco. Use HTTPS e WSS. Nunca use um token técnico
com poderes de escrita. Provisione leitor restrito no agente e no banco.
O hub não certifica os privilégios do driver.

O administrador cadastra o par `agentId` e `id`, uma referência aprovada
versionada, um alias de banco e a identidade da fonte verificada. O dialeto
`sybase` representa SQL Anywhere. O contrato admite também `mssql` e `postgres`.
Não use identidade de localizador como prova durável. Os objetos abaixo são
contratos de teste para projeções previamente revisadas pelo responsável da
fonte. A migração do hub não cria objetos no ERP.

| Referência | Projeção de teste | Campos adicionais a id, empresa e filial |
| --- | --- | --- |
| vendas-v1 | bi.vendas | data_venda, valor_total decimal em texto com duas casas |
| estoque-v1 | bi.estoque | data_movimento, quantidade inteira |

Cada linha requer `id` inteiro positivo único na projeção e representável
com exatidão em JavaScript. Ambos os modelos aceitam uma empresa e uma filial
por concessão e período de até 366 dias. Datas comerciais locais sem conversão
de fuso. O hub aceita data civil ou meia-noite exata sem fuso
(`2026-12-01T00:00:00.000`) e devolve `2026-12-01`. Sem nulos, colunas extras
ou arredondamento voluntário. Prefira DECIMAL textual no agente. Para novos
formatos, registre um modelo revisado com SQL fixo, filtros vinculados, colunas
e validação de saída. Fontes que usam o mesmo formato reutilizam o modelo sem
alterar código. Não aceite SQL ou identificadores físicos do consumidor.

## Administração

Prefixo `/api/v1`. Exija JWT de User administrador ativo sem vínculo de
instalação no token. Use `POST /admin/datasets/credentials` com
`{"kind":"issue","channel":"mcp","clientId":"<UUID>"}`. A resposta contém
`credentialId`, `expiresAt` e a credencial opaca exibida uma única vez. Guarde-a
no cofre do consumidor. O banco guarda somente seu hash SHA-256. Validade de
30 dias. Emita uma chave por aplicação, inclusive para separar dois servidores
MCP. Para rotacionar, emita nova chave, conceda os vínculos necessários e
retire a antiga com `{"kind":"withdraw","credentialId":"<UUID>"}`. A retirada
remove todas as concessões dessa chave.

Cada canal inicia sem acesso. Todos admitem apenas leitura cadastrada.

| Canal da chave | Consumidor | Publicação e concessão | Bridge genérica e escrita |
| --- | --- | --- | --- |
| powerbi | Power BI | independentes | negadas |
| excel | Excel | independentes | negadas |
| mcp | servidor MCP | independentes | negadas |
| external_api | API externa | independentes | negadas |

Consulte `GET /admin/datasets/vendas?agentId=<UUID>` para obter a revisão.
Cada ação em `POST /admin/datasets/vendas` inclui `agentId`, `revision` e
`kind`. Use revisão 0 apenas para criar. Releia a revisão após conflito 409.
IDs em minúsculas, até 48 caracteres, começam por letra e permitem dígitos,
hífen e sublinhado. Os nomes `agents` e `credentials` são reservados.

| kind | Outros campos | Efeito |
| --- | --- | --- |
| register | template, database, dialect, identityHash | Cria desabilitado. Substituição remove publicações e concessões anteriores |
| enable | enabled | Liga ou suspende globalmente. Reativar preserva publicações anteriores |
| publish | channel, enabled | Muda apenas o canal escolhido e invalida suas continuações |
| grant | credentialId, company, branch | Concede ou substitui o escopo mediante vínculo Client × agente ativo |
| revoke | credentialId | Retira a concessão nesse dataset e agente |

A publicação e a concessão precisam coexistir. Emitir a chave não concede
leituras. O vínculo atual do Client, seu estado, versão de autoridade e época
das credenciais, o proprietário do agente e o estado das contas são conferidos
novamente. Retirar o vínculo Client × agente elimina suas concessões.
Mudanças administrativas geram registros em `audit_events` na mesma transação.
O evento técnico `dataset_read` correlaciona requisição, RPC, canal, agente,
dataset, duração e resultado, sem linhas, SQL, cursores ou chaves.

## Consumo pelas integrações

Envie `Authorization: Dataset <credencial>` em todas as chamadas. A chave
identifica o Client e o canal. O servidor ignora o User-Agent como prova e
recusa seletores de integração no corpo e cabeçalhos de substituição.
Os envelopes seguem `success`, `data` ou `error` e `requestId`.

1. `GET /datasets/agents` lista agentes elegíveis com sessão local pronta.
2. `GET /datasets?agentId=<UUID>&page=1&pageSize=50` lista os datasets do
   agente com paginação de até 100 por página. Uma chave pode ter várias
   fontes e agentes. Acima de mil concessões publicadas a leitura é recusada.
3. `GET /datasets/vendas?agentId=<UUID>` e `GET /datasets/vendas/schema?agentId=<UUID>`
   retornam os mesmos metadados públicos e parâmetros. Catálogo e schema
   descrevem o cadastro, sem executar SQL. A verificação da fonte física é
   feita pelo agente na leitura.
4. `POST /datasets/vendas/execute` serve tanto à prévia quanto à importação.

```json
{
  "agentId": "11111111-1111-4111-8111-111111111111",
  "parameters": {"CodEmpresa": 1, "CodFilial": 3, "DataInicial": "2026-12-01", "DataFinal": "2027-01-01"},
  "pagination": {"pageSize": 1000, "cursor": null}
}
```

Início inclusivo e fim exclusivo. A omissão da filial usa a única filial
autorizada. Resultados incluem `columns`, `rows`, `schemaVersion` e
`pagination`, inclusive com zero linhas. Para prosseguir, repita todos os
filtros, a chave, o agente, o dataset e o tamanho da página. Troque apenas
`cursor` pelo `nextCursor` recebido. Termine com `hasMore=false` e
`nextCursor=null`. Descarte a extração parcial em qualquer falha.

A leitura exige `sqlReadOnly: 1`, `sourceIdentity: 1` e
`sqlGuardedPagination: 1` do agente autenticado. O hub envia
`sql.execute` individual com ID, parâmetros nomeados, `expectedSource` e
`read_only: true`. Começa por `page=1` e `page_size`, depois usa apenas
`cursor` como paginação. Revalida após a fila e antes da resposta. O cursor
externo é opaco, de uso único, vinculado à chave, fonte, versão, filtros,
escopo e ordenação. Exige afinidade com a réplica do agente. Expira em cinco
minutos e se perde ao reiniciar. Há até 512 continuações por processo,
mil páginas por extração, mil linhas e 1 MiB de linhas por página, duas
leituras simultâneas por Client e processo, com espera de RPC de 30 segundos.

| HTTP | Conduta |
| --- | --- |
| 400, 401, 403 | Corrigir parâmetros ou obter autorização vigente |
| 409, 410 | Conferir capacidade, revisão, integridade e validade do cursor |
| 422 | O agente recusou a consulta. Não tratar como tabela vazia |
| 429, 503 | Suspender a carga. Não reenviar automaticamente após despacho incerto |

Não há snapshot entre páginas. A validação de ordem, contagens, escopo,
metadados e `truncated=false` detecta várias inconsistências, mas alterações
retroativas podem mudar totais. Para conciliação contábil exija fonte estável.
Revogar impede novas leituras, sem apagar cópias já importadas.

## Validação e reversão

Use PostgreSQL local descartável, banco exclusivo `datasets_test` em
`127.0.0.1`, `DATABASE_URL` apontando para ele, `NODE_ENV=test`,
`CONTAINER_PERSISTENCE_MODE=prisma` e `CONTAINER_EMAIL_SENDER_MODE=noop`.
Execute `npm run db:migrate:deploy` e
`npx vitest run --config tests/config/vitest.datasets.config.mjs`.
O [teste integrado](../../tests/integration/datasets.postgres.ts) usa HTTP,
Prisma e Socket.IO reais no loopback com agente simulado. Ele verifica 2.501
chaves, lotes 1.000/1.000/501, R$ 25.010,00, período vazio, páginas exatas,
recusa de outro cliente, isolamento API/MCP, falha RPC, agente offline e
revogação entre páginas e na fila. [Controles unitários](../../tests/unit/application/datasets/)
cobrem datas, duplicações, schema, vazamento, expiração e resultado incerto.

Amostras sintéticas gravadas pelo dispatcher do agente em PostgreSQL e SQL
Server passaram no validador de páginas. SQL Anywhere foi simulado com
`dialect=sybase`. Ainda dependem de homologação a fonte SQL Anywhere real,
os modelos físicos aprovados do ERP e o caminho completo com consumidores
externos. Não houve instalação ou validação no Desktop ou gateway.

Para suspender, desative o dataset ou retire a publicação afetada. Preserve
a auditoria. Em rollback do backend mantenha as quatro tabelas aditivas
sem uso. Descarte do schema apenas em banco descartável, na ordem concessões,
publicações, credenciais e datasets. Faça backup antes de qualquer migração
em ambiente persistente. O aceite coordenado de persona-v2 permanece inalterado.
