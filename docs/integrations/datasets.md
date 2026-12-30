# Datasets do plug_server

Para consultar o que foi entregue na revisão 6 e o que falta homologar, veja o
[plano de Datasets e as evidências](plano_datasets.md).

## Escopo e arquitetura

O contrato REST 2.6.0 permite importar leituras aprovadas de várias fontes
pelo mesmo servidor Express. O hub mantém o catálogo, as credenciais e as
permissões no PostgreSQL existente, via Prisma. A origem de cada leitura é
o banco acessado pelo agente. As rotas aparecem no OpenAPI mesmo quando
o módulo está desativado.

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

O administrador usa a autenticação do hub. O consumidor precisa de uma
credencial de integração e de um vínculo ativo em `client_agent_accesses`.
O hub usa `dispatchLocalDataset` para reutilizar a fila e o transporte da
bridge com uma verificação de acesso após a espera. A chave da integração
não autoriza `POST /api/v1/agents/commands`.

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
agente, Client e fonte seleciona um token exclusivo de leitura. A configuração
aceita até mil combinações. Repetir a combinação ou reutilizar o mesmo token
impede a inicialização. Rotação da configuração requer
recarga do processo. A revogação de uma publicação, chave ou concessão é
consultada diretamente no banco. Use HTTPS e WSS. Nunca use um token técnico
com poderes de escrita. Provisione leitor restrito no agente e no banco.
O hub não certifica os privilégios do driver.

Cada página consulta o PostgreSQL ao autenticar, imediatamente antes do
despacho e após validar a resposta. Na execução, o par agente e Dataset
restringe a consulta. Não há cache de permissões. O catálogo continua
consultando todos os vínculos. Se a chave tiver mais de mil concessões,
o banco determina primeiro quais estão vigentes na mesma consulta. Mais de
mil concessões visíveis bloqueiam também o acesso individual. Uma revogação
durante a espera cancela o envio ou impede a entrega dos dados recebidos.

O pool do Prisma pode reutilizar o plano PostgreSQL da consulta individual.
Cada chamada executa a consulta parametrizada com uma nova visão das permissões.
Se um intermediário perder o plano ou detectar conflito de nome (`26000` ou
`42P05`), o hub repete somente essa leitura local sem nome e passa a usar
consultas sem nome naquele pool. Outros erros interrompem a operação.
O hub nunca reenvia o comando ao agente nessa recuperação.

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

A concessão seleciona o validador estrito da página. Linhas de outro
modelo são recusadas mesmo sem metadados. Ao criar ou alterar um modelo,
revise também o [cálculo do tamanho](../../src/application/datasets/dataset_page_size.ts).
Ele usa os limites dos inteiros seguros e até seis bytes por unidade UTF-16
dos campos de texto. Se essa estimativa ultrapassar 1 MiB, o hub mede o
JSON exato antes de aceitar a página e avançar o cursor.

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
   Retorna `items` e `total` sem paginação. Não envie parâmetros de consulta.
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
`read_only: true`. O servidor revalida o acesso após a fila e antes da resposta.

### Limite de linhas por página

O consumidor define `pagination.pageSize` entre 1 e 1.000. O hub usa esse valor
validado em `options.max_rows` em **todas** as chamadas ao agente. Na primeira,
envia também `page=1` e `page_size`. Nas continuações, o cursor do agente
substitui `page` e `page_size`. Para uma página de 250 linhas, por exemplo,
`max_rows` permanece 250 até o fim da extração, mesmo se a última página
contiver apenas uma linha.

O agente verifica o limite de materialização antes de acessar o banco. Sem
`max_rows`, uma sessão com streaming pode herdar um limite de transporte alto
e recusar até uma página pequena com `SQL_READ_ONLY_UNAVAILABLE` (HTTP 422
em Datasets). O ajuste é interno a Datasets. Enviar `max_rows` no corpo HTTP
retorna 400. Mudar `pageSize` ao usar um cursor retorna 410 sem despacho.

O cursor externo é opaco, de uso único, vinculado à chave, fonte, versão,
filtros, tamanho da página, escopo e ordenação. Exige afinidade com a réplica
do agente. Expira em cinco minutos e se perde ao reiniciar.
Há até 512 continuações por processo,
mil páginas por extração, mil linhas e 1 MiB de linhas por página, duas
leituras simultâneas por Client e processo, com espera de RPC de 30 segundos.

| HTTP | Conduta |
| --- | --- |
| 400, 401, 403 | Corrigir parâmetros ou obter autorização vigente |
| 409, 410 | Conferir capacidade, revisão, integridade e validade do cursor |
| 422 | Outra recusa RPC. Não tratar como tabela vazia |
| 429 | Pausar a carga e respeitar [`Retry-After`](#controle-de-vazão-por-agente) |
| 503 | Suspender a carga. Não reenviar automaticamente após despacho incerto |

Não há snapshot entre páginas. A validação de ordem, contagens, escopo,
metadados e `truncated=false` detecta várias inconsistências, mas alterações
retroativas podem mudar totais. Para conciliação contábil exija fonte estável.
Revogar impede novas leituras, sem apagar cópias já importadas.

## Validação e reversão

### Migração e validação

Siga o [roteiro de migração conforme o histórico da base](../api/management_migrations.md#escolher-o-caminho).
Na transição H01/H02, conclua a contração antes de aplicar
`20261228163000_dataset_catalog` com `npm run db:migrate:deploy`.
A migração cria `datasets`, `dataset_publications`, `dataset_credentials` e
`dataset_grants`, sem publicar modelos nem conceder acesso. A ativação
depende também da [configuração de leitura](#segurança-e-fontes).

Para reproduzir o teste, use PostgreSQL local descartável, banco exclusivo `datasets_test` em
`127.0.0.1`, `DATABASE_URL` apontando para ele, `NODE_ENV=test`,
`CONTAINER_PERSISTENCE_MODE=prisma` e `CONTAINER_EMAIL_SENDER_MODE=noop`.
Execute `npm run db:migrate:deploy` e
`npx vitest run --config tests/config/vitest.datasets.config.mjs`.
O [teste integrado](../../tests/integration/datasets.postgres.ts) usa HTTP,
Prisma e Socket.IO reais em loopback com agente simulado. Confira os
[resultados e limites do ensaio](plano_datasets.md#conciliação-de-vendas).

### Controle de vazão por agente

O hub admite até **960 páginas por agente em uma janela móvel de 60 segundos**.
Cada página custa uma chamada, inclusive nas continuações. O limite é local
à réplica da sessão e compartilhado por todos os Clients, canais e modelos
daquele agente. Reiniciar o hub zera a contagem local. O agente mantém sua
própria proteção de 1.200 RPCs por minuto, que inclui tráfego de outros
serviços. A margem de 240 chamadas não garante capacidade reservada.
Os limites HTTP por IP e de concorrência por Client continuam independentes.

O hub verifica a permissão e o limite antes de enviar e repete a verificação
após a fila. A recusa de vazão local devolve HTTP 429 sem consumir o cursor.
A validade original de cinco minutos continua correndo. Se a página já foi
despachada, o cursor fica consumido, mesmo quando o agente recusa a leitura.
O hub nunca repete a consulta.

O erro JSON-RPC `-32013` com ID correspondente também resulta em HTTP 429
e suspende novas leituras desse agente. O cabeçalho `Retry-After` informa
o tempo mínimo em segundos inteiros, arredondado para cima. O hub aceita
`error.data.retry_after_ms` inteiro de 1 a 60.001 ms e usa 61 segundos
se a indicação faltar ou for inválida. A resposta não inclui a mensagem
nem os demais dados enviados pelo agente.

Ao receber 429, aguarde antes de solicitar outra página. O cabeçalho sozinho
não comprova se houve despacho. Não faça reenvio automático. Se o cursor já
foi consumido ou expirou, descarte a extração incompleta e preserve a última
importação válida. Uma nova leitura exige autorização vigente.

### Benchmark de Datasets

Para uma verificação curta com a configuração de teste acima, use um banco descartável recém-migrado
e uma URL sem parâmetros. Execute `npm run test:perf:datasets` isoladamente.
O ensaio cria contas, chaves e publicações sintéticas nesse banco. Descarte
o banco após a medição e use um clone limpo para cada repetição.

O [ensaio](../../tests/performance/datasets.bench.ts) mede duas páginas por
extração, da primeira requisição HTTP ao recebimento da continuação. A
autenticação, o PostgreSQL e o transporte Socket.IO são reais. O agente é
simulado, sem ODBC. Cada modelo usa dois perfis, 250 linhas por página com
uma concessão e 1.000 linhas com 200 concessões. Oito extrações aquecem
cada perfil e 48 são medidas em série. A verificação confere as linhas
ordenadas, os cursores e dois despachos distintos por extração.

Escolha arquivos distintos com `DATASETS_BENCH_REPORT_PATH` (saída padrão
`tmp/datasets-bench.json`) e `DATASETS_BENCH_BASELINE_PATH` (referência
opcional). Sem referência, o comando verifica o fluxo e registra a medição.
Com referência, o [comparador](../../tests/performance/dataset_bench_report.ts)
recalcula os percentis e a vazão por perfil, rejeita amostras incompletas,
p95 acima de 105% da base ou vazão abaixo de 85%. O p99 é diagnóstico.
Alterne as revisões na mesma máquina com o mesmo executor e mantenha todas
as rodadas. Compare também os tempos absolutos e a dispersão. Uma execução
isolada não estabelece ganho de desempenho em produção.

A cada envio à `main`, a [CI](../../.github/workflows/ci.yml) executa
`Datasets bench` em paralelo com os demais testes. A revisão anterior e a
nova usam o mesmo ensaio em clones separados do banco PostgreSQL migrado.
O artefato `datasets-bench` guarda os dois SHAs e os relatórios disponíveis,
inclusive em caso de regressão. A etapa `Required` exige sucesso nessa
comparação nos envios à `main`.

#### Diagnóstico pareado de Datasets

O [workflow de diagnóstico](../../.github/workflows/datasets-shadow.yml) roda
separadamente nos envios à `main`. A decisão oficial continua em `Datasets bench`.
Ambos usam a [mesma carga](../../tests/performance/dataset_bench_workload.ts)
e registram os tempos por página. A comparação obrigatória usa quatro pares
A/B entre a revisão anterior e a nova. O diagnóstico define de antemão
duas séries de oito pares. Cada série intercala quatro pares A/B e quatro
pares A/A da revisão anterior para medir a variação com código idêntico.
A segunda percorre os pares em ordem inversa e troca o lado que começa.
As duas séries são obrigatórias e formam uma só rodada de diagnóstico.

1. Cada par usa processos independentes e dois clones novos do banco modelo.
   Em Linux, `taskset` fixa os dois processos na mesma CPU lógica permitida.
   O executor confere a afinidade efetiva e a [ordem](../../tests/performance/dataset_bench_schedule.ts)
   dos blocos. São 16 extrações por bloco na comparação obrigatória. O
   diagnóstico usa quatro, com uma exceção na medição de Estoque/1.000.
   Os lados alternam a prioridade a cada bloco.
   A espera pela vez fica fora da medição. Cada perfil ocupa cada posição uma
   vez por grupo de quatro pares e usa 64 aquecimentos e 288 extrações medidas
   por lado em cada par. Não descarte os picos.
   No diagnóstico do GitHub, o PostgreSQL descartável usa outra CPU lógica,
   de preferência em outro núcleo. O workflow confere a afinidade do banco
   antes e depois. Os dois ensaios carregam os quatro perfis na ordem do
   catálogo, executam `ANALYZE` nas nove tabelas de autorização e conferem
   as estimativas e as 402 concessões de cada clone antes de começar.
   Cada agente simulado mantém uma ou 200 concessões, conforme o perfil.
   As consultas de autorização continuam dentro do tempo medido.

   Ambos fazem uma passagem inicial de 80 extrações por
   perfil em ordem fixa, com os mesmos agentes da medição. Cada processo
   completa 320 extrações antes de começar a sequência rotativa. Com os
   64 aquecimentos e as 288 medições, cada agente usa 864 das 960 páginas
   permitidas por minuto. Os turnos `prime:*` e os tempos em `preparation`
   ficam separados da medição. Ao reutilizar o agente, o ensaio espera o Hub
   retirar o registro anterior. Recusa de registro interrompe a coleta sem
   reenvio. A coleta exige a passagem completa nos dois lados e não remove
   nenhuma extração da série medida. Na comparação obrigatória, os
   24 turnos de preparação por lado (cinco blocos e uma barreira por
   perfil) preservam a ordem e a prioridade dos 92 turnos seguintes.
   Para reavaliar artefatos antigos sem `preparation`, use o comparador
   da revisão que os produziu.

   Em Estoque/1.000, após os 64 aquecimentos, o diagnóstico repete nove
   vezes a sequência fixa de blocos `3, 3, 3, 4, 5, 5, 5, 4`. Cada ciclo
   soma 32 extrações por lado. Em 16 delas a base começa, nas outras 16
   a candidata começa. Cada lado retoma a CPU em segundo lugar nove vezes
   em cada uma das quatro posições de um ciclo de quatro extrações.
   Os 72 blocos medidos são idênticos em A/A e A/B. O agendamento independe
   dos tempos e das coletas de memória observadas.
2. Compare a página inicial e a continuação. `initial`, `before` e `after` medem
   as consultas de permissão no ingresso, antes do despacho e após a resposta.
   `postgres` mede o tempo com conexão alocada **dentro** dessas consultas.
   O [medidor](../../tests/performance/dataset_bench_probe.ts) associa o
   pedido de conexão à consulta de permissão e confere a identidade do
   cliente na devolução ao pool. Uma conexão de outra tarefa não entra
   nesse tempo. Sua eventual interferência no tempo total permanece.
   Uma conexão sem devolução ou duas conexões simultâneas na mesma
   verificação invalidam a coleta.
   `outbound` vai do fim da segunda consulta à recepção pelo agente simulado.
   `inbound` vai daí até o início da terceira consulta e inclui verificação de
   resposta. Essas janelas incluem trabalho local. Evite somar os percentis ou
   interpretar sobreposição com GC como prova de causa.
3. O [comparador](../../tests/performance/dataset_bench_decision.ts) calcula
   por perfil o p95 e a vazão das 1.152 extrações de cada revisão por série,
   além da mediana das quatro razões candidata/base por par. Para aprovar, os dois
   sinais devem respeitar **p95 ≤ 105% da base e vazão ≥ 85%**. Cada par
   também deve manter o piso de vazão. Uma violação isolada do p95 de um
   processo fica registrada e suas amostras continuam no cálculo conjunto.
   Se os dois sinais ultrapassarem o limite de p95, ou a vazão conjunta
   ficar abaixo do piso, a comparação obrigatória reprova. Divergência de
   p95 ou queda de vazão isolada gera `inconclusive`.
   No diagnóstico, as duas séries A/B precisam passar individualmente por
   esse critério. Consulte `profiles[].panels` em `round-*.json`. O diagnóstico
   também calcula os dois sinais com 2.304 extrações por lado e a mediana
   dos oito pares de cada grupo. O maior desvio A/A entre os dois sinais, em qualquer
   direção, amplia a faixa A/B de cada métrica. Divide-se o menor sinal por
   esse fator e multiplica-se o maior por ele. É uma faixa empírica, sem
   nível de confiança estatística atribuído. Um controle instável impede
   aprovação. Não há compensação entre perfis.
4. Só uma decisão inconclusiva permite uma confirmação completa, também com
   duas séries no diagnóstico. Ela pode
   confirmar falha ou manter o bloqueio. Uma segunda rodada favorável isolada
   não aprova. Falha de integridade, interrupção ou amostras faltantes deixam
   `incomplete`. O processo retorna 0 para aprovação, 2 para reprovação ou
   incerteza e erro de execução para coleta inválida.

Os [controles sintéticos](../../tests/performance/dataset_bench_controls.ts)
usam cópias das distribuições por perfil. Igualdade e +4% devem passar.
+5,1%, +8%, +10% e uma pausa que derruba a vazão sem mudar o p95 devem falhar.
Os testes unitários cobrem também os valores exatos de 105% e 85%.

Para reproduzir, prepare a revisão anterior em outra pasta com dependências,
Prisma e os mesmos arquivos de medição conforme o workflow. Use exclusivamente
um PostgreSQL descartável em `127.0.0.1`, com `datasets_test` migrado,
sem conexões abertas, URL sem parâmetros e permissão para criar os clones.
Configure `NODE_ENV=test`, `CONTAINER_PERSISTENCE_MODE=prisma`,
`CONTAINER_EMAIL_SENDER_MODE=noop` e `DATASET_BENCH_ISOLATED=true`.

```sh
node --import tsx tests/performance/run_dataset_comparison.mjs --base ../referencia --gate
node --import tsx tests/performance/run_dataset_comparison.mjs --base ../referencia
```

O primeiro comando grava em `tmp/datasets-bench/<uuid>/` e o segundo em
`tmp/datasets-shadow/<uuid>/`. Consulte `decision.json` junto com `plan.json`,
`history.json`, `turns-*.json`, `round-*.json`, `controls-*.json` e os relatórios
individuais. Cada tentativa tem IDs próprios. Se um processo do diagnóstico
falhar, consulte `failure-<id>.json` para identificar rodada, par, lado e,
quando disponíveis, o último turno concedido ao processo e a localização
no código de medição. O arquivo omite a mensagem e a saída bruta. A rodada
interrompida permanece `incomplete`. O artefato inclui apenas JSON.
Compare fases e dispersão dentro da mesma máquina. Uma confirmação favorável
não substitui o resultado final de `decision.json`.

Para reproduzir o isolamento do diagnóstico em Linux, siga a etapa de medição
do workflow apenas com o contêiner PostgreSQL criado para o ensaio. O
[seletor de CPU](../../tests/performance/dataset_bench_cpu.ts) exige ao menos
duas CPUs lógicas permitidas. Confira a CPU do serviço em `/proc/1/status`
dentro do contêiner e informe o número em `DATASET_POSTGRES_CPU`. A variável
sozinha não fixa a CPU. No plano, `affinity` representa os processos Node,
`blockSize` indica o tamanho padrão e `postgresCpu` fica como `unverified`
quando a CPU do banco não foi informada. No diagnóstico, use
`profileBlockOffsets` na [ordem do catálogo](../../tests/performance/dataset_bench_report.ts)
para localizar o começo de cada bloco a partir do aquecimento, com índice
inicial zero. O último valor (352) marca a barreira final. O executor
confere os turnos dos dois lados contra esses pontos.

##### Estoque/250 na comparação obrigatória de `1c6e8d3`

Na [CI obrigatória](https://github.com/cesar-carlos/plug_server/actions/runs/52841823756/job/163577139247),
base e candidata tinham a mesma impressão digital da aplicação. O p95
conjunto de Estoque/250 subiu 5,27% (9,456 → 9,955 ms), a mediana dos
pares subiu 3,94% e a vazão caiu 0,41%. A confirmação (+1,01% de p95)
preservou a decisão `inconclusive`. O [diagnóstico separado](https://github.com/cesar-carlos/plug_server/actions/runs/52841823638)
passou na primeira rodada, inclusive em Estoque/1.000. Os executores eram
diferentes e os tempos absolutos não são diretamente comparáveis.

Na comparação obrigatória, a ordem dos perfis determinava a população do
clone. Os pares 1, 2, 4 e 7 mediam Estoque/250 com 2, 1, 402 e 202 concessões,
respectivamente. Quando o perfil abria o processo, o p95 dos dois lados juntos
foi 11,477 ms nas primeiras 96 medições e 9,555 ms nas últimas 96. Nas outras
posições, foi 10,086 e 9,059 ms. A preparação fixa separa a partida do processo
da rotação e mantém o mesmo conjunto de concessões em todas as posições.

Os [testes dos turnos](../../tests/unit/performance/dataset_bench_linux.test.ts)
conferem os blocos de 16 e a sequência completa. Os [testes de decisão](../../tests/unit/performance/dataset_bench_decision.test.ts)
rejeitam relatórios sem preparo e preservam o bloqueio se apenas o p95
conjunto exceder 105% da base.

Na reprodução local com o comando `--gate`, os dois lados usaram a aplicação
de `1c6e8d3`, Linux x64 em Docker sobre WSL2 e Node 26.15.1 na CPU 0.
O PostgreSQL 16.13 descartável ficou na CPU 2, conferida no contêiner.
O workflow obrigatório do GitHub não fixa a CPU do banco. Cada execução
local mediu 9.216 extrações e verificou 24 controles sintéticos.

| Estoque/250 | p95 base → candidata | Variação do p95 conjunto | Mediana dos pares | Variação da vazão | Decisão do perfil |
| --- | ---: | ---: | ---: | ---: | --- |
| Preparo por perfil | 16,486 → 17,376 ms | +5,40% | −2,06% | −1,70% | Inconclusiva |
| Preparo fixo | 26,713 → 25,913 ms | −3,00% | +3,88% | −3,67% | Aprovada |

A execução anterior reprovou no conjunto por Vendas/1.000. Com preparo
fixo, os quatro perfis passaram na primeira rodada, com 928 turnos
conferidos e 2.560 extrações de preparo separadas das medições.
Em Estoque/250, as variações individuais de p95 ainda foram de −3,74%
a +11,93%. As execuções ocorreram em momentos distintos, com duração
aproximada de 180 e 291 segundos. Esses resultados não demonstram ganho
de velocidade. Falta validar a comparação corrigida no GitHub Actions.

##### Estoque/1.000 na revisão `5d95082`

No [diagnóstico do GitHub](https://github.com/cesar-carlos/plug_server/actions/runs/52825289494),
a aplicação tinha a mesma impressão digital nos dois lados. O p95 de
Estoque/1.000 variou −0,42% na primeira série e +6,91% na segunda
(12,437 → 13,296 ms). A mediana dos pares da segunda série subiu 6,54%.
O p95 das duas séries juntas variou +2,93% e o limite superior com o
controle A/A chegou a +5,13%. A confirmação (+0,31%) preservou a decisão
`inconclusive`.

Nos 64 relatórios, 4.171 de 4.444 intervalos entre extrações com coleta de
memória (GC) duraram exatamente quatro extrações. Com blocos fixos de quatro,
as 36 retomadas em segundo lugar por processo sempre caíam na mesma posição
desse ciclo. Na segunda série A/B da rodada inicial, 281 extrações da base
e 283 da candidata coincidiram com GC. Dessas, 5 e 42, respectivamente,
ocorreram na retomada. O par 11 também teve aumento de p95 sem nenhuma
dessas coincidências. O desequilíbrio explica um risco da medição, sem
estabelecer uma causa única para a variação.

O [teste de regressão](../../tests/unit/performance/dataset_bench_linux.test.ts)
simula coletas em posições distintas e confirma que um atraso sustentado
de 5,1% ainda reprova. Nenhuma amostra histórica foi corrigida ou descartada.

Na validação local, os dois lados usaram a aplicação de `5d95082` em
Linux x64 sobre WSL2, com Node 26.15.1 na CPU 0 e PostgreSQL 16.13
descartável na CPU 2. Uma tentativa inicial parou no par 6 sem indicar a
causa. O par completou em isolamento. Os números abaixo vêm apenas da
execução completa com registro de falhas, com 32 pares, 73.728 extrações
medidas nos quatro perfis e 48 controles sintéticos conferidos.

| Estoque/1.000 | p95 base → candidata | Variação do p95 conjunto | Variação da vazão | 1ª série, p95 conjunto / mediana dos pares | 2ª série, p95 conjunto / mediana dos pares |
| --- | ---: | ---: | ---: | ---: | ---: |
| Rodada inicial | 33,128 → 32,184 ms | −2,85% | +0,13% | +3,56% / +1,26% | −2,06% / +0,65% |
| Confirmação | 40,598 → 39,686 ms | −2,25% | +0,30% | −2,06% / −3,33% | −0,15% / +5,46% |

Para conferir a distribuição, conte por lado as retomadas em segundo lugar
com `gcMs` positivo em pelo menos uma das duas páginas. Use os turnos
medidos, excluindo apenas o preparo e o aquecimento. A diferença absoluta
média entre os lados caiu de 16,22 no ensaio local anterior com blocos fixos
para 1,72 por par. A máxima caiu de 36 para 9. Isso mede o equilíbrio
das retomadas. O tempo de GC continua integralmente no p95.

Estoque/1.000 passou na rodada inicial. Vendas/250 e Estoque/250 exigiram
confirmação. Nesta, a segunda série de Estoque/1.000 ficou bloqueada pela
mediana de +5,46%. Nos pares 13 e 14, o p95 subiu 24,74% e 12,28%.
Em ambos houve 10 retomadas com GC na base e 9 na candidata. A duração
das pausas ainda variou. No par 13, a sobreposição com GC passou de 10 ms
em uma extração da base e em 12 da candidata.

A decisão final permanece `inconclusive`. Os dois lados executaram o mesmo
código e a medição local levou cerca de 42 minutos. A próxima validação
deve conferir a dispersão e a duração no executor Linux do GitHub,
preservando os limites, as duas séries e a confirmação única.

##### Estoque/250 na revisão `6efff91`

No [diagnóstico do GitHub](https://github.com/cesar-carlos/plug_server/actions/runs/52803793085),
as revisões tinham a mesma impressão digital da aplicação. O p95 de
Estoque/250 variou +5,46% na primeira série e +0,71% na segunda. A mediana
dos pares da primeira série também ultrapassou o limite (+5,55%). O p95
conjunto (+2,42%) e a confirmação favorável não anulam o resultado
`inconclusive`.

Nas duas rodadas, quando Estoque/250 abria o processo, o p95 das primeiras
96 extrações medidas foi 12,51 ms e o das últimas 96 foi 9,58 ms. Nas demais
posições, os valores foram 10,07 e 10,11 ms. A ordem também determinava
quantas concessões já estavam no banco. A preparação em ordem fixa separa
a partida do processo da medição e mantém a mesma população nos clones.
O [teste de regressão](../../tests/unit/performance/dataset_bench_decision.test.ts)
preserva o bloqueio quando apenas uma das séries passa.

Na reprodução local, o medidor anterior também interrompeu uma coleta
com `Overlapping pool usage` ao observar conexões concorrentes do pool
inteiro. Os [testes do medidor](../../tests/unit/performance/dataset_bench_probe.test.ts)
reproduzem a entrega de uma conexão em fila e a liberação de outro cliente.
Essa falha local é distinta da divergência entre as duas séries completas
no GitHub.

Com a correção, o comando de diagnóstico acima completou a rodada e a
confirmação em Linux x64 sobre WSL2, Node 26.15.1 na CPU 0 e PostgreSQL
16.13 descartável na CPU 2. Os dois lados usaram a aplicação de `6efff91`,
idêntica à de `258fe30` para os arquivos verificados. Os 32 pares somaram
73.728 extrações medidas e 48 controles sintéticos com os resultados
esperados. Coletas interrompidas durante o desenvolvimento ficaram de fora.

| Estoque/250 | p95 base → candidata | Variação do p95 conjunto | Variação da vazão | 1ª série, p95 conjunto / mediana dos pares | 2ª série, p95 conjunto / mediana dos pares |
| --- | ---: | ---: | ---: | ---: | ---: |
| Rodada inicial | 28,533 → 30,368 ms | +6,43% | −1,47% | +8,72% / +2,99% | +1,95% / +4,57% |
| Confirmação | 37,786 → 36,945 ms | −2,22% | +0,43% | +3,05% / +5,72% | −2,11% / −1,00% |

A primeira série excedeu 5% em um dos dois sinais nas duas rodadas.
Nos pares A/A, a variação individual de p95 em Estoque/250 foi de −14,89%
a +11,16%. O diagnóstico permaneceu `inconclusive`. A coleta local levou
cerca de 47 minutos e não demonstra que as duas rodadas cabem nos 30 minutos
do workflow. A próxima validação deve medir a duração e a dispersão em
um executor Linux sem carga concorrente. Preserve os limites, os dois
painéis e a confirmação única.

##### Diagnóstico paralelo de 30/12/2026

O [diagnóstico de `c920696`](https://github.com/cesar-carlos/plug_server/actions/runs/52626404633)
terminou inconclusivo. Na confirmação, os controles A/A de Estoque/1.000
apresentaram fator de ruído de 1,0964. Na reprodução local, com 401 concessões
em cada clone, apenas um já tinha recebido estatísticas automáticas durante
a medição. A verificação anterior ao aquecimento também detectou estimativas
ausentes em ambos os clones com 400 concessões.

Ensaios locais com a mesma aplicação de `c920696` nos dois lados, Linux x64
em Docker sobre WSL2, Node 26.15.1, PostgreSQL 16.13 e dados sintéticos.
Com blocos de quatro e PostgreSQL na CPU 2, separado dos processos Node na
CPU 0, a mediana do desvio absoluto do p95 dos pares A/A foi 6,64% e 3,72%
nas duas rodadas. Com estatísticas preparadas, foi 2,53% e 3,46%. Ambos os
ensaios ficaram inconclusivos. A coleta final com duas séries espelhadas
obteve 2,29% nas 32 comparações A/A (oito pares × quatro perfis),
com máximo de 8,46%.

| Perfil | p95 da primeira série | p95 da segunda série | p95 conjunto | Vazão conjunta |
| --- | ---: | ---: | ---: | ---: |
| Vendas/250 | −1,30% | −0,31% | −3,19% | +2,00% |
| Estoque/250 | −2,64% | −1,22% | −1,87% | +1,02% |
| Vendas/1.000 | +1,24% | +0,89% | +2,11% | −0,96% |
| Estoque/1.000 | +0,95% | +4,95% | +1,69% | −1,14% |

As variações são relativas à base. O p95 conjunto é recalculado sobre
as amostras das duas séries. A rodada final passou sem confirmação em cerca
de dez minutos, com 36.864 extrações medidas e 24 controles automáticos.
Em 192 verificações adicionais com cópias dos tempos, os 96 casos até 5%
passaram. Acima de 5%, 48 atrasos uniformes reprovaram e 48 concentrados
a partir do p95 bloquearam a aprovação por incerteza. A coleta maior custa
mais tempo de CI. Os resultados locais medem estabilidade e sensibilidade
do diagnóstico. A execução no GitHub continua necessária para avaliar
a variação no ambiente hospedado.

No caminho obrigatório, sem a preparação de estatísticas, Vendas/1.000
reprovou (+7,48%) e Estoque/1.000 ficou inconclusivo (+15,16%).
Após aplicar a mesma preparação aos dois clones desse ensaio, os quatro
perfis passaram na primeira rodada. As variações foram −6,01% e +0,04%
em Vendas e Estoque de 250 linhas, e −0,28% e −1,23% nos mesmos modelos
de 1.000 linhas. O ensaio manteve quatro pares, blocos de 16 e os limites
originais. As medições ocorreram em momentos diferentes e não isolam
o efeito de cada mudança.

##### Controle em Linux de 29/12/2026 com o protocolo anterior

Na [CI de `390e833`](https://github.com/cesar-carlos/plug_server/actions/runs/52619396350/job/162829734929),
Estoque/250 variou de 11,816 para 13,264 ms (+12,25%) sem mudança no código
da aplicação. No [diagnóstico anterior](https://github.com/cesar-carlos/plug_server/actions/runs/52619396556),
um par de código idêntico chegou a +22,3%. O p95 de apenas 48 extrações
correspondia ao terceiro maior tempo. Dois processos medidos em sequência
podiam observar condições diferentes ao longo do ensaio.

Reprodução em Linux x64 local (Docker sobre WSL2), Node 26.15.1 e PostgreSQL
16.13 descartável, com a aplicação de `390e833` nos dois lados. A medição
curta anterior ultrapassou 5% em 4 das 16 comparações individuais. Com blocos
intercalados e sem afinidade de CPU, Vendas/250 ficou inconclusivo mesmo após a
confirmação favorável. Com afinidade verificada, a comparação obrigatória
passou em uma rodada com 9.216 extrações medidas e 24 controles corretos.

| Perfil | p95 base (ms) | p95 candidata (ms) | Variação do p95 | Variação de vazão |
| --- | ---: | ---: | ---: | ---: |
| Vendas/250 | 11,786 | 12,095 | +2,63% | +0,78% |
| Estoque/250 | 11,880 | 12,201 | +2,70% | −1,25% |
| Vendas/1.000 | 17,551 | 17,506 | −0,26% | −0,08% |
| Estoque/1.000 | 18,467 | 17,933 | −2,89% | +2,68% |

Dois p95 individuais ainda excederam 5%. As medições desses processos foram
incluídas integralmente. O ensaio compara a estabilidade de instrumentos
com amostragens diferentes. Não mede ganho da aplicação nem substitui a
validação do novo protocolo nos executores do GitHub.

O diagnóstico separado foi inconclusivo nas duas rodadas. A primeira
registrou +2,78% em Estoque/250 e −4,61% no respectivo controle A/A,
com limite superior empírico de +7,74%. Na confirmação, os quatro perfis
tiveram incerteza. A duração de um par chegou a 58 s, ante 36 s nos
primeiros pares. Os 48 controles sintéticos das duas rodadas funcionaram.
Não use essas rodadas para concluir que uma revisão ficou mais lenta ou
mais rápida. Investigue a variação no executor antes de atribuí-la ao hub.

Um ensaio adicional sobre cópias dos tempos da comparação obrigatória
aplicou atraso apenas a partir do p95 de cada lado, por perfil. Todos os
24 casos de 0%, +4% e +5% passaram. Os 24 casos de +5,1%, +8% e +10%
ficaram inconclusivos e bloquearam a aprovação por divergência entre
o p95 conjunto e a mediana dos pares. Os testes de [regressão](../../tests/unit/performance/dataset_bench_linux.test.ts)
cobrem desvios concentrados e a divergência inversa.

##### Ensaio de estabilidade de 29/12/2026 com o protocolo anterior

O diagnóstico local comparou `9abae0a` com `fbde3f4` no Windows x64, Node
26.15.1 e PostgreSQL 16.15 descartável. As duas rodadas foram inconclusivas.
Os 32 processos verificaram 12.288 extrações medidas e 32.768 páginas
incluindo aquecimento. Os 48 controles sintéticos deram o resultado esperado.

| Perfil | Mediana dos p95 da base e da candidata (ms) | Confirmação (ms) |
| --- | ---: | ---: |
| Vendas/250 | 14,32 → 13,37 | 14,27 → 13,44 |
| Estoque/250 | 14,18 → 12,93 | 13,44 → 12,80 |
| Vendas/1.000 | 19,42 → 18,69 | 18,63 → 18,30 |
| Estoque/1.000 | 18,67 → 17,59 | 19,18 → 17,48 |

Cada mediana resume quatro processos. Em Estoque/250, um par A/A variou
+23,94% na primeira rodada. Na comparação isolada do instrumento antes e
depois da extração da carga compartilhada, com a aplicação fixa em `fbde3f4`,
o critério oficial reprovou Estoque/250 (13,05 → 14,50 ms, +11,05%).
São experimentos distintos. A dispersão impede concluir ganho ou atribuir
a variação ao HTTP 429. Esse resultado motivou a investigação em Linux.

#### Medição local de 29/12/2026

Referência `e74cec0` e candidato local com validação por modelo, consulta
direcionada, plano reutilizável e limite de bytes antes da serialização HTTP.
Ambos utilizaram o mesmo executor em Windows x64 com Node 26.15.1,
PostgreSQL 17.12 e 52 migrações. A ordem foi A, B, B, A, B, A, A, B,
com A como referência e B como candidato. Cada processo começou com um
clone limpo do mesmo banco. Os tempos são medianas dos quatro p95 de
extrações de duas páginas, com 192 extrações por perfil e versão.

| Modelo | Linhas por página | Concessões | p95 base | p95 local | Variação |
| --- | ---: | ---: | ---: | ---: | ---: |
| Vendas | 250 | 1 | 46,56 ms | 26,93 ms | −42,2% |
| Estoque | 250 | 1 | 50,81 ms | 22,40 ms | −55,9% |
| Vendas | 1.000 | 200 | 103,55 ms | 29,27 ms | −71,7% |
| Estoque | 1.000 | 200 | 103,53 ms | 25,71 ms | −75,2% |

No primeiro ensaio sem reaproveitamento do plano, três comparações de
páginas pequenas excederam o limite de p95. Após o ajuste, as 16 comparações
da nova série passaram nos limites de p95 e vazão. O ensaio local de perda
do plano também confirmou a leitura da nova geração da publicação e o
bloqueio após revogação. Os perfis variam simultaneamente o tamanho da
página e a quantidade de concessões. Compare versões dentro de cada perfil.
Para a medição de Vendas com agente Windows, driver real e SQL Anywhere 16,
consulte a [comparação em Release](plano_datasets.md#desempenho-com-o-agente-em-release).
Ela mantém o hub fixo e mede o efeito das mudanças do agente.

### Suspensão e reversão

Para suspender, desative o dataset ou retire a publicação afetada. Preserve
a auditoria. Em rollback do backend mantenha as quatro tabelas aditivas
sem uso. Descarte do schema apenas em banco descartável, na ordem concessões,
publicações, credenciais e datasets. Faça backup antes de qualquer migração
em ambiente persistente. O aceite coordenado de persona-v2 permanece inalterado.
