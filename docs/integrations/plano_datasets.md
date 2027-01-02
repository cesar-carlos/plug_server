# Plano de Datasets — revisão 6

**Situação em 02/01/2027.** O backend de leitura está na `main`. Vendas
passou pelo caminho HTTP → hub → agente → SQL Anywhere 16 com dados
sintéticos. Faltam a conciliação do ERP, a validação de Estoque no driver
e a importação pelo Power BI Desktop e pelo gateway. A existência das
rotas e da migração não comprova ativação para um cliente. O módulo exige
[configuração e autorização explícitas](datasets.md#segurança-e-fontes).

| Fase da revisão 6 | Estado e evidência |
| --- | --- |
| 0 e 1 · Diagnóstico e prova de conceito | Leitura validada pela API. O catálogo é paginado. A lista de agentes ainda não tem paginação. A prova no Desktop depende do conector. |
| 2 · Backend | Vendas e Estoque, concessões por integração, migração, limites por página e [controle de vazão](datasets.md#controle-de-vazão-por-agente) implementados. Novas projeções exigem modelos aprovados no servidor. |
| 3 · Conector | Pendente. A entrega autorizada abrange backend, testes e documentação. Faltam código M, pacote `.mez`, navegação, conversão de tipos e `TestConnection`. |
| 4 · Homologação | [Vendas sintéticas](#vendas-no-sql-anywhere-16) conciliadas. Os testes dos canais via HTTP não certificam os aplicativos consumidores. Consulte o [roteiro restante](#o-que-falta-para-homologar). |
| 5 e 6 · Escrita e sessões | Entregas futuras da API externa e MCP. O transporte de `sql.operation.*` e as transações locais do driver não fornecem o catálogo de mutações nem sessões interativas. Power BI permanece somente leitura. |

A autorização de produção de [persona-v2](../../contracts/persona-v2-release.json)
permanece independente.

## O que foi entregue

O hub reutiliza a autenticação, o vínculo Client × agente e o transporte
RPC. O histórico do módulo distingue quatro mudanças.

| Revisão do hub | Entrega |
| --- | --- |
| `59fb51c` e `15e8d24` | REST 2.6.0, catálogo e publicação por canal, migração e correção da transição H01/H02. |
| `e74cec0` | [Orçamento por página](datasets.md#limite-de-linhas-por-página) na primeira leitura e nas continuações. |
| `971a794` | Otimizações de leitura e [benchmark de Vendas e Estoque](datasets.md#benchmark-de-datasets). |
| `fbde3f4` | HTTP 429 com `Retry-After`, limite compartilhado na réplica e tratamento de `-32013`. |

## Contratos entre os projetos

A implementação inicial do agente `58dffeb1` usou `odbc_fast` 5.3.1.
O agente [adotou 5.3.3 em `e0368bf3`](https://github.com/cesar-carlos/plug_agente/blob/e0368bf38b909f7a689ca85cbcd31f37c94896cc/pubspec.yaml).
O hub exige `sqlReadOnly`, `sourceIdentity` e `sqlGuardedPagination` v1
na sessão ativa, além da autorização da fonte. A versão instalada por si
só não autoriza a leitura.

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

### Regressão do limite de linhas

Em `0d57480`, com streaming negociado, o agente podia avaliar o teto de
transporte de 50.000 linhas contra o limite padrão de materialização de
10.000, mesmo para uma página de 1.000. A recusa ocorria antes da conexão
ODBC e chegava ao consumidor como HTTP 422. Datasets agora envia
[`max_rows` em todas as páginas](datasets.md#limite-de-linhas-por-página).

Os [testes do comando](../../tests/unit/application/datasets/dataset_reader.test.ts)
verificam a primeira página e o cursor de Vendas e Estoque. O teste integrado
com agente simulado reproduziu o 422 antes do ajuste. Depois, conferiu
Vendas em três páginas e Estoque em páginas de duas e uma linha. Também
recusou a troca de tamanho antes do despacho e aceitou o mesmo cursor
com o tamanho original.

### Vendas no SQL Anywhere 16

Em 29/12/2026, o hub local sobre `0d57480` com a correção acima recebeu
requisições HTTP e encaminhou as leituras por Socket.IO ao agente Dart com
`odbc_fast` 5.3.1 e SQL Anywhere 16.0.0.2043 de 64 bits. O agente usou
também a correção local da consulta de permissões em
`SYS.SYSTABLEPERM.stable_id`. A base de vendas era sintética e estável.
O PostgreSQL descartável do hub recebeu as 52 migrações e persistiu as
concessões e 21 eventos administrativos de Datasets.

- **Conciliação.** As 2.501 vendas autorizadas somaram R$ 25.010,00. As
  chaves ordenadas, datas e valores coincidiram com a referência tanto em
  três páginas (1.000, 1.000, 501) quanto em onze (dez de 250 e uma de 1).
  Nenhum dos quatro registros de controle entrou na extração.
- **Acesso.** Das 220 requisições HTTP, 191 tiveram sucesso e 29 foram
  recusadas como previsto (400, 401, 403 ou 410). A suspensão do Power BI
  manteve o acesso pelo canal Excel. A republicação invalidou o cursor
  anterior. Os canais foram exercitados pela API.
- **Transporte.** Com teto negociado de 50.000, o agente recebeu 149
  leituras com `max_rows=1000` e 11 com `max_rows=250`. Foram 53 inícios
  e 107 continuações, com 160 IDs distintos, sem erro, reenvio ou fila
  pendente. O agente confirmou 160 rollbacks e 160 conexões fechadas.

Depois do aquecimento, cada medição local reuniu 20 extrações completas de
três páginas, com 50.020 linhas e 4.158.540 bytes de respostas JSON por
medição. O p95 da extração inclui a leitura das três páginas pela API.

| Extrações simultâneas | p95 por página | p95 por extração | Vazão total |
| --- | ---: | ---: | ---: |
| 1 | 109,50 ms | 319,10 ms | 8.881 linhas/s |
| 2 | 169,31 ms | 422,71 ms | 12.668 linhas/s |

O hub chegou a dois pedidos em voo. O agente mediu no máximo uma conexão
ODBC simultânea. Os tempos descrevem esse ensaio em loopback. A homologação
de Estoque com o driver real e a capacidade em produção continuam em aberto.

### Desempenho com o agente em Release

Em 29/12/2026, o [hub `971a794`](https://github.com/cesar-carlos/plug_server/commit/971a7949783ebad5de3972cb84cdf167da5e7422)
ficou fixo nas quatro rodadas em loopback. A API de Datasets usou Prisma
com PostgreSQL 16.15 descartável e 52 migrações. O agente Windows x64 em
Release recebeu os pedidos por Socket.IO e leu a mesma base sintética pelo
`odbc_fast` 5.3.1 e SQL Anywhere 16. A referência A foi
[`d518ea1f`](https://github.com/cesar-carlos/plug_agente/commit/d518ea1fb8dd902b64dd839cc7e397f627856297).
B incluiu as otimizações do agente sobre essa base. Ambos usaram a mesma
entrada de teste, sem interface gráfica.

Cada tempo abaixo cobre uma extração HTTP de 2.501 vendas até a leitura e
decodificação da última página. Para cada perfil e versão, os percentis
usam as 100 amostras reunidas de duas rodadas, por posto mais próximo.
A vazão soma as linhas das extrações simultâneas no tempo medido.

| Linhas por página | Extrações simultâneas | Mediana A → B (ms) | p95 A → B (ms) | Redução p95 | p99 A → B (ms) | Linhas/s A → B |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1.000 | 1 | 224,2 → 100,5 | 294,2 → 135,8 | 53,8% | 313,0 → 138,4 | 10.626 → 23.188 |
| 250 | 1 | 691,2 → 327,4 | 900,3 → 386,0 | 57,1% | 979,0 → 420,9 | 3.418 → 7.429 |
| 1.000 | 2 | 307,5 → 136,1 | 444,6 → 164,1 | 63,1% | 479,0 → 197,4 | 13.988 → 33.588 |
| 250 | 2 | 1.087,0 → 404,0 | 1.420,4 → 531,5 | 62,6% | 1.469,5 → 575,0 | 4.281 → 11.344 |

**Como repetir.** Manter hub, fonte e permissões fixos. Reiniciar apenas
o agente entre A1, B1, B2 e A2. Seguir a ordem da tabela nas duas primeiras
rodadas e a ordem inversa nas duas últimas. Por perfil, aquecer com quatro
extrações e medir outras 50. Pausar 62 segundos entre os blocos de uma e duas
extrações simultâneas, antes do próximo aquecimento. As 800 medições excluem
as pausas e os 64 aquecimentos. Houve compilação concorrente no início de A1.
Só no par B2/A2, sem essa interferência, o p95 caiu entre 48,2% e 64,7%.

**Integridade.** Cada extração completa preservou a ordem, os valores e o
total de R$ 25.010,00. Incluindo controles e aquecimento, foram 6.253
requisições HTTP, 6.179 sucessos e 74 recusas esperadas (400, 401, 403 e
410). Os 6.136 IDs de leitura coincidiram nas duas pontas, sem duplicações.
O agente leu 2.204.880 linhas, com 6.136 rollbacks e conexões fechadas.

**Limite observado.** Na tentativa inicial sem pausas, B1 recebeu dois
HTTP 422 após 1.199 leituras e uma chamada de perfil em menos de um minuto.
As duas requisições foram recusadas antes do dispatcher, em linha com a
janela móvel de 1.200 RPCs do agente. O código RPC original não ficou no
log do hub. A série completa acima foi reiniciada com pausas idênticas e o
mesmo limite do agente. O limite HTTP global foi ampliado apenas no hub de
teste. A vazão por bloco não estima a capacidade sustentada em produção.

### Ensaio local de controle de vazão

Em 29/12/2026, uma rodada separada validou o [tratamento de HTTP 429](datasets.md#controle-de-vazão-por-agente)
com as alterações locais sobre o hub `9abae0a` e o agente `46e30b3e`.
Esses commits identificam as bases anteriores à mudança. O ensaio usou
dados sintéticos, PostgreSQL 16.15 descartável, agente em Release e SQL
Anywhere 16. Cada credencial ficou restrita ao seu uso. O token de Vendas
não concedeu acesso a `agent.getHealth`.

1. Após 960 leituras, o hub recusou três páginas antes do envio, com
   `Retry-After: 25`. Passados 62 segundos, o cliente de teste completou
   as duas extrações pendentes, de 250 e 1.000 linhas por página. Uma
   segunda apresentação do cursor usado recebeu 410.
2. Em nova janela, 1.200 chamadas autenticadas de saúde ocuparam o limite
   do agente. A próxima leitura foi recusada com `-32013` e 55.864 ms de
   espera. O hub devolveu 429 com `Retry-After: 56` e bloqueou outra chave
   durante a pausa. Após 57,15 segundos, novas extrações terminaram no
   mesmo socket. Não houve reenvio automático.
3. As 1.054 requisições HTTP incluíram cinco respostas 429 e nenhuma 422.
   Os 987 IDs de leitura coincidiram nas duas pontas. Uma chamada parou na
   proteção do agente. As outras 986 leram 241.096 linhas, com 986 rollbacks
   e conexões fechadas. O hub terminou sem duplicações nem fila pendente.

### Validação por versão do driver

- **5.3.1** — Os ensaios de Vendas e HTTP 429 acima cobrem o caminho
  completo pela API. A comparação em Release avaliou uma otimização
  anterior à mudança das consultas de permissões.
- **5.3.2** — Em 30/12, o mesmo agente Release alternou a verificação
  padrão de papéis e permissões (A) e uma consulta combinada experimental
  (B). As duas variantes verificaram identidade e permissões antes e
  depois de cada página. Em oito rodadas, os 3.472 IDs foram únicos,
  com 3.472 rollbacks e 1.400.560 linhas conferidas, incluindo aquecimento.
- **5.3.3** — Os [controles do agente](https://github.com/cesar-carlos/plug_agente/blob/main/docs/testing/e2e_odbc.md#datasets-and-sql-anywhere)
  verificaram paginação nativa e streaming separadamente. Falta repetir
  a comparação HTTP de Datasets com essa versão e a DLL correspondente.

#### Estabilidade da consulta combinada

A primeira comparação de 5.3.2 avaliou várias alterações do agente juntas.
O p95 excedeu a margem em três perfis. A tabela mostra a contraprova
desses perfis com os mesmos dois binários e, em seguida, a repetição com
um único binário e apenas a opção de consulta alterada. C1 significa uma extração por vez e C2, duas simultâneas.
A afinidade restringiu os núcleos usados pelo ensaio, mas a máquina continuou
compartilhada. As duas séries incluem todas as medições após aquecimento.

| Linhas por página e concorrência | Contraprova anterior | Repetição com afinidade | Extrações por variante na repetição |
| --- | ---: | ---: | ---: |
| 1.000 C1 | +37,15% | −61,27% | 48 |
| 1.000 C2 | +30,07% | −24,13% | 96 |
| 250 C2 | +38,77% | −16,59% | 96 |

**Decisão em aberto.** A carga externa elevou a referência em 1.000 C1.
No último par de 1.000 C2 o p95 subiu 9,36%. O resultado agregado
favorável não comprova estabilidade. Manter as consultas separadas por
padrão. O [diagnóstico Linux](datasets.md#diagnóstico-pareado-de-datasets)
mede o hub com outra carga e não substitui este ensaio.

Para confirmar em máquina exclusiva, fixar hub, fonte, limites, DLL e
um único executável Release para A e B. Executar A1, B1, B2, A2, B3, A3,
A4 e B4. Inverter a ordem dos perfis a cada par, aguardar 62 s entre pares
e usar duas ondas de aquecimento e 12 medidas por perfil e rodada.
Conferir 434 leituras por rodada, chaves, totais, autorização e rollbacks.
Calcular o p95 pelo posto mais próximo sem arredondamento e exigir
`p95(B) ≤ 1,05 × p95(A)` em cada perfil. Registrar interferências e manter
a decisão pendente se o ambiente comprometer a comparação.

### Controle separado de streaming

Na [bridge REST](../api/api_rest_bridge.md#fluxo-resumido), a correção
local aceita blocos antecipados e preserva a recusa do agente quando há
outro stream ativo. Em 30/12, com SQL Anywhere 16 e 5.3.2, houve 320
chamadas, 162 streams entregues, 80 respostas materializadas e 78 recusas
sem HTTP 503 ou entrega parcial. A reserva antecipada no agente evitou
ler linhas nas 39 recusas da variante nova. Esse controle usou SQL comum
e credencial própria. Datasets continua a usar páginas protegidas.
A recusa de capacidade de streaming não é o HTTP 429 de Datasets.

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

1. **ERP no SQL Anywhere.** Validar as projeções e regras de Vendas e Estoque
   com o responsável pela fonte. Repetir em uma base de teste autorizada do
   ERP com identidade verificada e credencial somente leitura. Conferir
   chaves, totais, filiais e as duas bordas do período.
2. **Várias fontes e identidades.** Repetir o fluxo com agentes e bancos
   distintos, rotação e expiração de chaves. Verificar os consumidores
   externos de API e MCP.
3. **Consistência e carga.** Alterar uma venda entre páginas e medir o efeito.
   O cursor não congela os dados. Validar uma fonte estável antes de conciliar
   valores financeiros. Repetir as medições com volume, rede e concorrência
   representativos do piloto.
4. **Desempenho.** Repetir a [comparação exclusiva](#estabilidade-da-consulta-combinada)
   antes de decidir sobre a consulta experimental.
5. **Consumidores e operação.** Quando o conector estiver disponível, conferir
   a mesma referência no Desktop e no gateway, inclusive após reinício e falha
   no meio da carga. Preservar a última importação válida. Ensaiar
   [suspensão e reversão](datasets.md#suspensão-e-reversão) antes do piloto.
