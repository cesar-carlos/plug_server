# Changelog

Todas as mudancas notaveis neste projeto serao documentadas aqui.

O formato segue orientacoes de [Keep a Changelog](https://keepachangelog.com/pt-BR/1.0.0/).

## [Unreleased]

- O [bridge REST](docs/api/api_rest_bridge.md) passa a reunir blocos de `sql.execute` que chegam antes de `rpc:response`. Isso evita o 503 por perda de blocos no streaming nativo e preserva a confirmação do pedido, os limites de materialização e o prazo original.
- Uma conclusão com falha antes do primeiro bloco preserva o erro JSON-RPC do agente sem disputar a vaga de outra consulta simultânea.

- A [comparação obrigatória de Datasets](docs/integrations/datasets.md#diagnóstico-pareado-de-datasets) e o diagnóstico preparam os quatro perfis em ordem fixa antes da medição. Assim, Estoque/250 encontra as mesmas 402 concessões em qualquer posição. Em Estoque/1.000, apenas o diagnóstico varia o tamanho dos blocos para evitar que a retomada de um processo coincida sempre com a mesma fase da coleta de memória. Os dois ensaios isolam o tempo de conexão de cada verificação de permissão. Os critérios de aprovação e os limites de p95 e vazão permanecem iguais.

- A CI amplia de 128 para 512 os fluxos medidos por repetição no [benchmark Socket](docs/performance/performance_hub_agent.md) de loopback sem atraso. A comparação mantém os mesmos limites nas duas revisões.

- REST 2.7.0 permite distinguir o [vínculo atual do histórico de aprovação](docs/api/management_mcp.md#pedidos-de-acesso-no-console). O primeiro pedido pode recusar reenvios implícitos. Reenvio e reabertura aceitam a situação e a revisão esperadas. A caixa do proprietário localiza um pedido pelo ID em qualquer página.

- [Controle de vazão de Datasets](docs/integrations/datasets.md#controle-de-vazão-por-agente) limita as leituras a 960 páginas por minuto por agente na réplica. O hub preserva o cursor quando recusa a página antes do despacho e traduz o erro RPC `-32013` em HTTP 429 com `Retry-After`, sem reenviar a consulta.

- [Datasets](docs/integrations/datasets.md#limite-de-linhas-por-página) limita `max_rows` ao tamanho de cada página, inclusive nas continuações. Isso evita recusas de leitura por um limite de transporte maior que o permitido para materialização. A API pública e a bridge genérica permanecem iguais.

- REST 2.6.0 adiciona [Datasets de leitura](docs/integrations/datasets.md) com credenciais por integração, cadastro e revogação por fonte. O módulo começa desativado. A bridge preserva os pedidos antigos e informa capacidades opcionais de paginação protegida e descrição parametrizada.

- O [benchmark REST v18](docs/performance/rest_benchmark_diagnostics.md) verifica as amostras e todas as respostas, registra p99 e GC e permite uma confirmação automática de instabilidade. O limite de p95 continua em 5% e resultados inconclusivos bloqueiam a aprovação.

- A CI amplia a [amostragem do benchmark REST](docs/performance/e2e_benchmark_hub_agent.md#amostragem-do-catálogo-rest) de 256 para 768 pedidos por repetição em `catalog_small` e `managed_clients` e para 1.024 em `etag_poll`, mantendo os limites de desempenho.

- REST e `agents:command` registram [auditoria individual por comando](docs/observability/observability.md#auditoria-individual-de-comandos), incluindo recusas e erros RPC. Os testes em memória sem spool deixam de consultar o PostgreSQL para auditoria.

- REST 2.5.0 e Socket passam a aceitar [descrição de consultas, leitura protegida e metadados de colunas](docs/api/api_rest_bridge.md#consultas-protegidas). As duas extensões exigem adesão explícita do agente e do cliente. Pedidos legados continuam disponíveis.

- A CI exige [evidências por caso e por execução](docs/api/management_mcp.md#evidência-pendente-por-caso) e testa presença, autorização, recuperação e inscrições PWA em réplicas com PostgreSQL e Redis descartáveis.

- O Socket devolve `clientRequestId` opcional nas respostas de `agents:command`, inclusive para notificações, lotes e erros. REST e Socket validam o contexto de rastreamento do agente e [sinalizam resultado incerto após despacho](docs/api/api_rest_bridge.md#erros-http-proxy). Pedidos expirados na fila deixam de ser enviados quando a vaga é liberada.

- O REST e o Socket passam a informar `agent_offline` para um agente ativo e autorizado sem rota mesmo antes da primeira conexão local. Clientes que tratavam apenas o 404 devem conferir [o resultado JSON-RPC](docs/api/api_rest_bridge.md#erros-http-proxy). Os [logs de comandos](docs/observability/observability.md#falhas-em-comandos-rest-e-socket) distinguem fechamento pelo cliente, perda de conexão do agente e entrega incerta.

- O [benchmark REST](docs/performance/e2e_benchmark_hub_agent.md#comparação-do-detalhe-de-agente-entre-rest-230-e-240) valida a presença local e a descoberta de origem nos dois cenários de atualização de perfil. A comparação com a referência 2.3.0 preserva os limites de desempenho.

- O Docker e a CI usam Node.js 26.15.1. A atualização inclui correções de segurança do Nodemailer e do CodeQL, além de novas versões do driver PostgreSQL, da validação de telefones, do OpenTelemetry e das ferramentas de desenvolvimento e teste.

- O [contrato REST 2.4.0](docs/api/api_rest_bridge.md#contrato-versionado-do-plug_mcp) distingue presença local, remota e offline no detalhe do agente. O OpenAPI identifica a versão REST e, se configurada, a revisão pública do build.
- O OpenAPI documenta as duas formas das listas de agentes, com e sem paginação, e os formatos de resposta da auditoria e dos dispositivos.

- A CI executa as duas suítes de administração global em um PostgreSQL separado e exige que todos os casos rodem nessa etapa.

- O [diretório administrativo](docs/api/admin_directory.md) permite consultar contas, decidir registros de proprietários, transferir e reativar agentes, consultar eventos e cancelar inscrições Web Push. O contrato de gestão cobre 84 operações HTTP.

- H03 separa a consulta de cadastros do proprietário da consulta de vínculos de agentes selecionados. A confirmação humana de uma proposta do MCP pode exigir a versão observada do cadastro ou da aprovação. Não há mudança de esquema.

- Durante a troca de versão, o Hub encaminha comandos REST sem streaming ao processo que mantém o agente conectado. Uma resposta perdida não dispara novo envio a outras réplicas. Operações SQL e ações com resultado incerto preservam as indicações de reconciliação na resposta HTTP. O operador pode conferir as conexões da porta anterior com `deploy/nginx/check-hub-drain.sh`.

- O contrato Client 2.3.0 admite ações vinculadas ao hash da definição e inserções e lotes protegidos pelo journal de operações. O Hub verifica capacidades da sessão autenticada e impede reenvios automáticos de solicitações protegidas.

- Lotes JSON-RPC com consultas vinculadas à identidade da base exigem suporte explícito a lotes na sessão autenticada do agente. Um item sem os recursos exigidos bloqueia o envio inteiro. O Hub evita reenvios de consultas verificadas quando falta a confirmação de recebimento.

- A administração global pelo MCP verifica o papel de administrador, a versão da autoridade e o estado do registro antes de confirmar mudanças em usuários ou agentes. O perfil de proprietário comum continua restrito aos próprios recursos.

- A preparação de revisão por IA exige um pedido pendente do próprio titular e permissões explícitas de consulta e preparação. A decisão continua no navegador autenticado.

- O Nginx verifica a prontidão do novo upstream antes da troca e retorna ao anterior se a verificação falhar.
- Uma versão de transição do Hub grava os códigos na rodada vigente durante a retirada do índice antigo, sem pausar os pedidos de acesso. A aprovação confere o código sob bloqueio antes de decidir.

- O MCP pode restringir a leitura delegada de agentes e pedidos antes da paginação pelo cabeçalho opcional `X-MCP-Agent-Ids`.

- A atualização de gestão em uma base existente exige expansão e retirada explícita dos escritores antigos. A nova migração corrige o índice por pedido que impedia manter códigos de rodadas diferentes. Os logs locais de acesso descartam a query string para proteger os links de aprovação.
- A gestão do MCP ganha uma projeção provisória `contracts/plug-mcp-management-v1.json`, gerada a partir do OpenAPI montado. Ela lista as 77 operações e os métodos RPC sem substituir o recorte de execução 2.2.0. Uma configuração opcional habilita a emissão e a revogação de concessões por sessão humana e a leitura delegada de agentes e pedidos, além do primeiro pedido, reenvio e reabertura pelo Client com tentativa única. As rotas ficam desligadas por padrão.

- A especificação REST também está disponível em `GET /openapi.json`, com o mesmo conteúdo e ETag de `GET /docs.json` quando o Swagger está habilitado.

### Gestão do MCP

- O catálogo permite selecionar a visão pessoal ou global. O servidor consulta o papel atual da conta antes de conceder acesso administrativo. Bloqueio e reativação invalidam as credenciais de acesso anteriores.
- As caixas Client e User exibem revisão e rodada do pedido. A aprovação e a recusa pelo proprietário ou pelo link de e-mail aceitam uma tentativa vinculada à revisão. O servidor recusa tentativas repetidas e rodadas divergentes.
- O banco mantém revisões de autoridade, tentativas, notificações e concessões de gestão. Uma prova ativa identifica apenas uma concessão.
- O envio de links de cadastro e recuperação aceita uma origem MCP configurada. As suítes de gestão exercitam os módulos em isolamento. A integração com as telas e ferramentas e o aceite operacional continuam pendentes.

### Added — Recuperação de instalação

- O proprietário pode [recuperar o agentId original](docs/runbooks/agent_installation_recovery.md)
  sem refazer os vínculos dos clientes. Após a troca, os próximos logins desse
  agente exigem a nova credencial de instalação.
- O hub pode retirar o cadastro provisório após o registro do original quando
  a prova de criação confere e não há dependências. A retirada fica auditada
  e impede a reutilização do UUID.

### Fixed — Limpeza do cadastro provisório

- A consulta interna de perfil no registro e a renovação de token com a
  mesma prova vinculada preservam a possibilidade de limpeza. Chamadas de
  clientes e cadastros com dados ou dependências continuam protegidos.

### Changed — Node.js do servidor

- O ambiente local, a CI e os três estágios do Dockerfile passam a usar Node.js
  26.15.0. Os contratos REST e Socket.IO permanecem iguais.
- Alterações em `Dockerfile` ou `.nvmrc` acionam os testes do agente Dart,
  a inicialização nativa no Windows e os benchmarks REST e Socket na CI.

### Fixed — interferência do medidor nos benchmarks REST e Socket

- O coordenador REST libera o timer de 120 segundos assim que o turno termina.
  O teste com dois workers reproduziu seis timers pendentes e verifica a liberação.
- O benchmark Socket consulta o heap do V8 em cada ponto de amostragem e mede RSS
  no amostrador de memória. As versões de medição são REST 11 e Socket 6.
  A CI usa o mesmo medidor nas duas revisões, com os limites existentes.
- A comparação Socket distribui as três rodadas de cada revisão em pares
  base/candidato, candidato/base e base/candidato, com um processo novo por
  rodada. Os seis relatórios individuais ficam no artefato da CI.
- O substituto do serviço de auditoria no benchmark Socket libera os eventos
  após o envio. Antes, o histórico do spy do Vitest mantinha cada evento no heap
  medido. Um teste com referência fraca verifica a liberação após GC explícito.
- O REST 12 aquece o primeiro cenário, `catalog_small`, com 2.304 pedidos.
  A comparação preserva as nove repetições de 256 pedidos por worker.

### Security — dependências de transporte e ferramentas

- Atualiza as resoluções de cross-spawn, Engine.IO, ws, glob e minimatch. O cliente
  Engine.IO dos testes também usa a versão corrigida de ws.
- Alterações no manifesto ou lockfile npm passam a acionar o benchmark Socket
  nos pull requests, além do benchmark REST, com os limites existentes.

### Fixed — prazos do gerador de carga REST

- Libera o timer de prazo de cada requisição do benchmark ao concluir ou falhar,
  em vez de acumular `AbortSignal.timeout` de 30 segundos entre as repetições.
  A regressão reproduziu 32 timers pendentes após 32 respostas; a correção
  preserva o prazo e o cancelamento externo, sem alterar contratos do servidor.
- Harness REST versão 10; limites, amostras e agregação permanecem iguais.
  A correção elimina uma fonte comprovada de trabalho residual do gerador;
  não constitui, por si só, evidência de estabilidade ponta a ponta ou de ganho
  de desempenho da aplicação.

### Changed — dependências de produção #56

- Atualiza express-rate-limit 8.7.5, libphonenumber-js 1.13.17 e Nodemailer
  10.6.1, mantendo Node 24 e os contratos públicos.
- Validação isolada: 2.707 testes passaram e 27 testes condicionados à
  infraestrutura foram ignorados; lint, tipos e árvore de dependências passaram,
  com zero vulnerabilidades na auditoria. Inclui cobertura de SMTP local,
  validação de telefones e proteção REST. Benchmarks permanecem com os mesmos
  limites; não se atribui ganho de desempenho à atualização.

### Fixed — revisão das atualizações #51, #52, #54 e #55

- Integra OpenTelemetry, dependências de produção/desenvolvimento e CodeQL
  4.39.4, mantendo Node 24 e contratos públicos. A PR #50 (Node 26) permanece
  pendente conforme a decisão de manter a versão atual do runtime.
- Adapta Web Push 4 aos exports nomeados. O import padrão antigo quebrava o
  envio e o tratamento de erros; seis regressões reproduziram a falha antes
  da correção. Testes usam criptografia e erros reais da biblioteca, cobrindo
  sucesso, 404/410, 429/500, timeout e bloqueio de endpoints não permitidos.
- Encerra recursos do SDK OpenTelemetry após inicialização parcial malsucedida,
  antes de permitir nova tentativa. Preserva a causa primária e registra falha
  de cleanup separadamente; duas regressões falharam antes e passaram depois.
- Fixa `effect` 3.22.5 somente na dependência de `@prisma/config`, corrigindo
  GHSA-7589-6fvf-x4pw sem downgrade de Prisma. O caso de backtracking foi
  interrompido pelo limite de cinco segundos na versão 3.20.0 e concluiu na
  corrigida; o teste usa processo isolado e entradas válidas e inválidas.
  A auditoria passou de três alertas altos transitivos para zero.
- A revisão preserva os limites de timeout, filas e benchmarks. Não atribui
  ganho de desempenho REST/Socket à atualização das bibliotecas.
- Separa o alias do compilador estável TypeScript 7.0.2 (`typescript-build`)
  do peer opcional experimental `@typescript/native` introduzido no ESLint.
  Mantém TypeScript 6 para lint; a validação existente `npm ls --all`
  reproduziu a incompatibilidade na CI e permanece obrigatória.
- Alinha a CI do agente atual ao Flutter 3.50.0 usado pelo `plug_agente/main`,
  resolvendo o conflito de `test_api` na preparação. Mantém Flutter 3.47.5
  para as versões instaladas v1.8.5/v1.8.6 e todos os testes da matriz.

### Changed — integração das atualizações de dependências

- Integra as PRs #46–#49: CodeQL 4.39.3, express-rate-limit 8.7.3,
  OpenTelemetry (auto-instrumentações 0.83, SDK/exportador 0.301 e resources 3.1)
  e ferramentas de desenvolvimento (ESLint 10.14 e Vitest/coverage 5.1).
- Mantém Node 24 e seus pins atuais; a PR #42 (Node 26) permanece pendente
  por decisão explícita do responsável. Sem mudança de contratos públicos.

### Fixed — prazo de consulta e cancelamento de execução remota

- `agent.action.getExecution` e `agent.action.cancel` enviam o prazo monotônico
  quando `deadlineClock: 1` é negociado, evitando `ACTION_IO_REQUEST_EXPIRED`
  imediato inclusive após o processo terminar. A exigência de capacidade I/O
  permanece separada: agentes antigos continuam atendendo esses controles.
- Revalida a sessão autenticada após a consulta de relógio antes do dispatch.
  Mantém assinatura, limites, erros, ausência de replay e o prazo fixo por lote.
  Regressões cobrem REST, Socket e relay, relógio inválido, legado e lotes;
  quatro casos reproduziram a ausência de prazo antes da correção.

### Fixed — progresso de Web Push e consultas internas

- O worker Web Push continua a busca após perder uma disputa de lease ou
  descartar uma entrega sem assinatura válida, de outro cliente ou com tipo
  inválido. A busca é limitada a 20 candidatos por chamada; preserva tentativas,
  leases e isolamento de clientes. Testes reproduziram a interrupção antes da
  correção e verificaram progresso e aquisição concorrente em PostgreSQL isolado.
- A consulta de presença de token calcula o booleano no PostgreSQL sem trazer
  o segredo para a aplicação. O detalhe reutiliza essa projeção, preservando
  tokens nulos/vazios, acesso inexistente e atualização imediata do resultado.
- Pedidos de acesso usam `Set` para excluir agentes já aprovados e removem
  filtros redundantes, mantendo ordem, deduplicação, debounce e notificações.
- Medição local em 08/11/2026 contra `d07dd07`, PostgreSQL 16 isolado, nove
  repetições alternadas após aquecimento: médias por repetição tiveram medianas
  de 4,178 → 3,423 ms para presença de 100 tokens e 2,728 → 2,586 ms para um
  token (50 consultas/repetição). A variação se sobrepõe; especialmente no caso
  unitário, não há conclusão de ganho estável de latência. O microbenchmark dos
  filtros com 100 IDs/50 aprovados passou de 120,16 → 5,27 µs por operação
  (10.000 operações/repetição). Essas medidas não comprovam ganho REST/Socket
  ponta a ponta; nenhum limite de aceite ou contrato público foi alterado.

### Documentation — evidências de revisão e regressão

- Reforça nas rules a comprovação de bugs corrigidos com testes que falham antes
  e passam depois, a cobertura de melhorias e a medição reproduzível de desempenho,
  sem relaxar limites de aceite.
- Alinha o guia de contribuição e de carga às rules, orienta o registro de
  validações pendentes e corrige um parágrafo inserido em um bloco Bash.

### Fixed — diagnóstico de perfil divergente

- Snapshots de registro mais antigos que o catálogo preservado pelo servidor
  passam a registrar `agent_profile_sync_requires_reconciliation`, com as duas
  versões e orientação de comparação. Não são tratados como sincronização bem
  sucedida nem armazenados no cache de sucesso; não há repetição automática.
- Documentada a recuperação de conteúdo e versão juntos no agente, preservando
  edições locais e concorrência otimista. A proteção contra sobrescrita de
  perfis mais novos e os contratos públicos permanecem inalterados.

### Fixed — diagnóstico de desconexões de agentes

- Preserva nos logs o motivo de desconexão do Socket.IO usando uma lista fechada
  de valores seguros; descrições livres e payloads não são registrados.
- Correlaciona pedidos interrompidos com agente, socket, request ID, método e
  recebimento de ACK. ACK não comprova execução ou consumo; não altera respostas,
  política de reconciliação ou proibição de replay automático.
- Mantém a proteção que recusa perfil remoto com versão inferior à do servidor.
  Na ocorrência investigada em 2026-11-07, o agente reconectou em cerca de 150 ms
  e enviou perfil v8 diante do v9 no hub. Os logs antigos não permitem determinar
  a causa da desconexão; não há evidência de que esse aviso seja perda de dados.

### Fixed — prazos de I/O remoto

- Negocia `agentActions.deadlineClock: 1` com o agente e consulta uma amostra
  monotônica da sessão autenticada via `rpc:clock.probe`, evitando que diferenças
  de horário civil alterem o prazo de requisições Action I/O.
- Mantém o orçamento original (até 30 segundos), descontando a espera pelo ACK;
  não renova prazos, repete comandos ou faz downgrade após falha da consulta.
  Pares sem a extensão preservam o contrato legado. Há uma ida e volta adicional
  por requisição ou lote; isto não representa uma otimização de latência.
- Valida a amostra recebida e rejeita orçamentos não finitos antes do envio.
  Inclui testes de compatibilidade, cancelamento, expiração, frame efetivo e
  negociação com ACK em conexão Socket.IO real.

### Fixed — dependências, compatibilidade e falhas de e-mail

- Atualiza `glob` apenas sob `swagger-jsdoc` para 14.0.4 e `gaxios` apenas sob
  `gcp-metadata` para 7.3.1, eliminando as duas cadeias dos seis alertas moderados
  de produção. Fixa `minimatch` 11.0.5 também para a cadeia de lint. Overrides
  temporários: remover quando os pacotes pais adotarem versões corrigidas;
  validar geração OpenAPI, coleta GCP, lint e contratos antes da remoção.
- Emite os avisos de prazo vencido de compatibilidade Socket somente quando
  `raw_json` está efetivamente selecionado. Mantém prazo, formatos públicos e
  bloqueio de `raw_json` em produção.
- Rejeição SMTP definitiva de destinatário (`EENVELOPE`, `RCPT TO`, 5xx)
  esgota imediatamente o orçamento existente da outbox; `attempts=maxAttempts`
  representa o estado terminal, não dez transmissões efetivas. Falhas temporárias
  e rejeições mistas preservam backoff. Logs registram a tentativa efetiva.
- Persiste somente metadados SMTP permitidos e orientação de recuperação,
  sem texto livre do provedor, endereços ou tokens; evita também exceder o limite
  de 1000 caracteres de `last_error`. Nenhum reenvio automático de dead letters.

- Advertise `agentActions.io` v1 in production when `ENABLE_ACTION_IO_HOMOLOGATION=true`. The default remains `false`.

- Provide an executable binary echo client with persistent intent and read checkpoints for REST and socket recovery.

- Add negotiated, authenticated action discovery to the REST/socket bridge and reference client.

### Fixed — revisão interna de concorrência, caches e autenticação

- Investiga a reprovação de `catalog_small` e corrige a ausência de afinidade de
  CPU no benchmark Windows: o coordenador fixa a CPU herdada pelos workers e
  verifica a afinidade real em cada relatório, como já ocorria no Linux.
- Com CPU controlada, a otimização TTL voltou a reprovar (`catalog_small`
  1,3899 ms → 1,4683 ms, +5,64%). Retira o controle de primeira expiração da
  otimização, preservando as correções funcionais de expiração e capacidade.
  Os dados não isolam a causa de baixo nível da variação; a mudança foi retirada
  por falhar repetidamente no critério de aceite.
- Validação final REST completa aprovada: oito ensaios, quatro por versão, com
  todos os limites originais. `catalog_small` 1,4306 ms → 1,4187 ms (-0,83%);
  throughput -0,75% a +1,57% e crescimento de heap -0,30% a +1,14% nos cenários.
  Os fingerprints de runtime finais são idênticos ao baseline: esta rodada valida
  a retirada, sem reivindicar ganho de performance. Evidências finais em
  `tmp/rest-bench-comparison/`, rejeição com CPU fixa em
  `tmp/cache-rest-pinned-rejected/` e série sem afinidade em
  `tmp/cache-rest-unpinned-reports/`.

- Corrige a causa dos timeouts REST no gerador de carga em Windows. Uma resposta
  HTTP vazia em loopback apresentou p50 de 15,44 ms com `fetch` e 0,23 ms com
  `node:http`, enquanto PostgreSQL/Redis triviais ficaram perto de 0,5 ms. O harness
  v9 usa `node:http` nas duas versões e preserva autenticação, JSON, ETag/304,
  cancelamento, cenários, repetições e limites. Relatórios v8 e v9 são incompatíveis.
- Conclui os oito ensaios REST v9 (quatro por versão) sem timeouts. O primeiro par
  levou cerca de 185 segundos, contra aproximadamente 900 segundos no v8.
  A comparação agregada **reprovou** em `catalog_small`: p95 de 1,01535 ms para
  1,07160 ms (+5,54%, limite +5%). Os demais limites passaram. Throughput variou
  entre -3,85% e +1,43%, e crescimento de heap entre -0,81% e +0,38%.
  Todas as medições foram mantidas; a otimização TTL foi posteriormente retirada,
  conforme validação final acima. Evidências em `tmp/cache-rest-unpinned-reports/` e histórico v8 em
  `tmp/cache-rest-old-reports/`.

- Avaliou evitar a varredura do cache TTL cheio antes da primeira expiração possível, preservando
  a política de descarte e os prazos. Microbenchmark local com 2.048 entradas e
  20 mil inserções, em oito rodadas alternadas após aquecimento, passou de
  254–303 ms para 11–14 ms. A medição cobre inserções com cache cheio e entradas
  válidas. Essa otimização foi posteriormente retirada por reprovar no gate REST.
- Compara o TTL anterior e otimizado em Windows/Node 24.18.0 com os mesmos
  limites dos benchmarks. Socket completo aprovado nas duas versões (oito testes
  por versão), com variação de p95 entre -20,35% e +0,10%, throughput entre +0,09%
  e +10,29% e crescimento de heap +0,02%. As diferenças observadas em um par
  completo não comprovam que todo o ganho decorre do cache.
- No REST com PostgreSQL 16 e Redis 7 descartáveis, um par completo passou nos
  limites originais (p95 -2,86% a +1,29%, throughput -1,23% a +1,65%). Os dois
  ensaios seguintes atingiram o timeout de 900 segundos, deixando essa primeira
  tentativa v8 incompleta. A conclusão com v9 está registrada acima.
  Relatórios locais da tentativa v8 em `tmp/cache-rest-old-reports/` e
  `tmp/cache-socket-before.json` / `tmp/cache-socket-after.json`.
- Corrige o watchdog do coordenador REST, que encerrava workers após 240 segundos
  apesar do prazo de 900 segundos do teste completo. O watchdog passa a 960 segundos
  para incluir inicialização e encerramento. O timeout do teste e os limites de
  regressão de latência, throughput e memória são preservados.

- Protege os contadores de concorrência REST e Socket contra liberações anteriores
  ao reset das filas e torna a liberação de vagas REST idempotente.
- Preserva o instante de cálculo dos percentis ao atualizar os contadores da fila,
  permitindo renovar as amostras usadas na detecção de sobrecarga por latência.
- Elimina colisões nas chaves do catálogo entre escopos, filtros ausentes, listas
  vazias e IDs com delimitadores. Normaliza ordem e duplicatas para reutilizar
  páginas de consultas equivalentes.
- Aplica a expiração do cache TTL no instante exato do vencimento e respeita sua
  capacidade quando a chave mais antiga é `undefined`.
- Rejeita tokens no instante exato da expiração, tanto na verificação compartilhada
  dos serviços quanto na transação Prisma de recuperação de senha.
- Reserva uma conexão PostgreSQL durante cada tarefa de manutenção para adquirir
  e liberar o advisory lock na mesma sessão. Descarta a conexão ao terminar e
  preserva a falha original da tarefa quando a limpeza também falha.
- Adiciona testes de regressão para as correções internas, preservando os contratos
  públicos. Validação local em 2026-11-06 com 2.608 testes aprovados e 25 ignorados,
  além de lint, análise de tipos e conferência dos contratos aprovados. A disputa
  dos locks entre réplicas em PostgreSQL real permanece pendente de validação.

### Changed — application version history

- Reconstruct the initial Git baseline and enforce changelog checks before release.

### Fixed — faithful I/O validation and diagnostics

- Apply the remaining hub deadline to each I/O item of a permitted mixed batch.
  Catalog refusals distinguish absent, disabled and incompatible advertisements.
- Reuse the queue admission signal across the bridge, validate canonical base64
  without decoding and re-encoding the block, and measure the JSON response
  envelope once when enforcing the negotiated byte limit.

- Return an explicit null Socket.IO receipt for `rpc:response` so the Dart
  callback in plug_agente 1.8.6 accepts it. Handle correlated relay refusals
  and explicit method-not-found errors in the reference client without replay.

- Explain unavailable I/O and SQL capabilities in Portuguese with explicit reason,
  origin and preflight recovery metadata retained by REST, socket and relay.

- Preserve safe action reconciliation details in consumer Socket failures and
  recognize that error envelope in the reference adapter without replay;
  do not expose unexpected native exception messages to the consumer.
- Synchronize the generated REST contract and compatibility baseline as additive
  version 2.1.0, including the already implemented I/O request fields.
- Reject inconsistent per-stream byte offsets and unsafe end offsets.
- Reject undefined faithful session objects while preserving legacy execution responses.
- Reject oversized reference-client input before encoding and reject malformed
  HTTP JSON/UTF-8 without exposing response contents or retrying mutations.
- Preserve canonical agent failure_code and the primary response-size failure
  when response-stream cleanup also fails; extend regression coverage.

### Added — faithful remote action I/O

- Relay negotiated agentActions.io v1 over REST, consumer socket and relay with
  method-specific validation, original binary payloads and typed unknown outcomes.
- Enforce deadline propagation, isolated read capacity, cancellation of abandoned
  waits and no ACK retry for mutations; preserve existing action contracts.
- Provide reference clients, shared agent fixtures and contract/integration tests.
  Consolidate integration documentation and correct internal/external links.
- Keep ENABLE_ACTION_IO_HOMOLOGATION disabled by default and preserve production
  release gates; completed development acceptance is not production activation.

- Isolated persona-v2 manual fixtures accept an explicit UTC lifetime up to two
  hours and stop cooperatively. Automated watchdog, authentication, SQL and
  approval limits remain unchanged; production deployment stays blocked.

- SQL operation contract 1.15.0 documents optional enumerated failureCode from the durable agent journal. Preserve it without native diagnostic text, outcome inference or automatic replay; production remains blocked.

- Contract 1.14.0 adds structural SQL operation transport with exact negotiated structureGuard v1, live async dispatch revalidation and optional Client detail projection. Require executing identity and proven metadata; preserve SQL and no-retry semantics. Shared DML publication in MCP remains pending and production blocked.

- Contract 1.13.0 exposes nullable negotiated sourceSchema/sourceConstraints in authorized Client agent detail. Live local registration is required; no SQL authority is inherited. Existing access gates and the production release block remain unchanged.

- Persona delegation contract 1.8.0: explicit persisted administrative ceilings,
  additive migration and conservative source-only defaults for existing credentials.
  Verification never expands scopes or authorizes agents/human operation approval.
  Production release remains blocked.

### Fixed — aceite coordenado persona-v2

- Guard e manifesto passam a exigir também shared-knowledge-and-compatibility, alinhados aos 14 gates do MCP. Nenhum gate foi concluído; deploy permanece bloqueado.

### Added — delegação Client persona-v2

- Contrato REST 1.7.0 com emissão/verificação/revogação de credencial opaca de
  identidade Client, vinculada a persona, origem e época das credenciais, por
  30 dias. Hash no hub, auditoria transacional de metadados e migration aditiva.
  Não emite JWT nem concede acesso ao agente ou aprovação humana. MCP usa a
  prova para setups de fonte; aceite integral e deploy continuam bloqueados.

### Added — homologação persona-v2 isolada

- O [auxiliar do Hub](tests/fixtures/homologation/persona_chain_hub.cts) atende
  o runner do MCP em memória ou com PostgreSQL isolado. O teste HTTP em memória
  verifica os acessos aprovados para três agentes. O teste histórico do agente
  1.8.6 agora fica no plug_node. A publicação continua bloqueada.

### Changed — TypeScript 7

- `build` e `typecheck` usam o compilador nativo TypeScript 7.0.2 (`@typescript/native`). O comando do dia a dia é `npm run tsc`.
- O pacote `typescript` continua na API 6 (`@typescript/typescript6`) porque o `typescript-eslint` ainda não carrega a API do 7. O lint type-aware não mudou. Os dois aliases voltam a um único `"typescript": "^7"` quando essa API estiver estável.
- `tsconfig` liga `noUncheckedSideEffectImports` e `stableTypeOrdering`, para o ESLint (6) e o `tsc` (7) aplicarem as mesmas regras. O emit e a linguagem permanecem os do 6.0.
- `npm run typecheck` passa a checar `src` e `tests`. Ajustes de tipo ficaram nos testes: `overrideEnv` para campos readonly de `env`, mocks completos e remoção de `agentId` duplicado no mesmo objeto.
- `ts-node` saiu. `dev` e os scripts de contrato seguem com `tsx`. O Dependabot ignora major de `@typescript/native` para não reescrever o alias.

### Fixed — comunicação Socket.IO com o agente

- O hub aceita os chunks colunares do contrato 2.11.2 e reconstrói os row maps antes da materialização REST e da entrega Socket. `rows` não vazio prevalece sem duplicação; tipos, nulos, Unicode e ordem são preservados conforme as fixtures do codec Dart.
- Validação de vetores e limites de linhas/bytes antes de expandir os chunks. A representação transformada deixa de reutilizar os bytes assinados originais pelo fast-path e passa pelo reencode e assinatura existentes.
- Contagem de linhas e orçamento da materialização usam a representação normalizada; bytes recebidos e normalizados são contabilizados separadamente. Os eventos, envelopes, erros e profile público permanecem iguais.

### Added — verificação cruzada e diagnósticos de comunicação

- Métricas agregadas `plug_sql_chunk_normalization_*`, fixture colunar compartilhada e testes de gzip/assinatura, materialização e relay real com consumidor lento e fast-path.
- Integração com o transporte Dart de produção em processo separado, gateway determinístico e smoke ODBC real opcional, somente leitura. Limpeza dos processos Flutter lançados pelo harness no Windows.
- CI cruzada registra revisions dos dois projetos e exige o contrato irmão, sem aceitar sua ausência como skip. Os cenários novos colunares são separados das comparações com versões que rejeitavam esses frames.

### Changed — documentação e aceitação da comunicação

- Contratos Socket, guia de clientes, REST/Swagger, configurações, observabilidade, performance e matriz de sincronização revisados. Documentados crédito recomendado de 12, normalização colunar, reencode e situação dos shims legados após os prazos históricos.
- Homologação e aprovação de desempenho permanecem pendentes: as comparações relativas locais falharam em p95, sem alteração dos limites. O estado da cobertura e as limitações estão em `docs/plug_agente/communication_sync_plug_agente.md`.

### Changed — docs de coordenacao com o plug_agente

- `docs/plug_agente/03_performance_roadmap.md` voltou a ser arquivo curto. O passo a passo dos itens 1–9 saiu: duplicava o ledger e citava codigo e changelog defasados.
- Extensoes de transporte documentadas como ADR 0009 / 0011 / 0012. ADR 0010 continua sendo presenca Redis.

### Changed — alinhamento com o contrato do plug_agente (pos-2.11.2)

- `sql.cancel` no bridge aceita `client_token`, `clientToken` e `auth` e encaminha a mesma credencial que iniciou o SQL. O agente cobre streaming, materializacao, batch e fila; token divergente volta `-32002` / `unauthorized` / `subreason` `cancel_token_mismatch`.
- Documentacao do bridge, relay, SDK, overview, configuracao, carga e sync com o agente alinhada a `agent.action.*`, atomicidade de `sql.bulkInsert`, promocao de SELECT para chunks, heartbeat por `trace_id`, sessao perdida no reconnect e ingestao de `agent.autoUpdate.diagnostics.push` (notificacao no `/agents`, nao endpoint HTTP).
- GZIP `auto` deixa de repetir a compressao quando a mesma faixa de tamanho de um evento nao encolhe (cache interna de 30s, sem o conteudo do payload). `always_gzip` nao usa essa cache. O gunzip para no menor teto que o contrato ja tinha (`originalSize`, 10 MiB, razao de inflacao), em vez de expandir o frame inteiro antes de recusar.
- Assinatura HMAC de `PayloadFrame` deixa de guardar o JSON canonico de frames acima de 64 KiB. O valor da assinatura nao muda; frames grandes deixam de pagar um SHA-256 extra so para a chave da cache.

### Added — contrato REST para o MCP

- Gerador determinístico `scripts/generate-plug-mcp-contract.ts` e artefato versionado `contracts/plug-mcp-rest-v1.json`, derivado do OpenAPI público.
- Scripts `npm run contract:generate` e `npm run contract:check`; a CI falha quando o contrato não está atualizado.
- O contrato cobre autenticação, agentes/acessos, comandos, policy, `sql.execute`, envelopes de erro/sucesso e metadados/timings de execução.
- Baseline versionado `contracts/plug-mcp-rest-v1.compatibility.json`: `contract:check` também falha se uma operação/status público perder campo de resposta, request ficar mais restritivo (required/tipo/enum/limites) ou se um campo novo ainda não foi registrado. Adição exige baseline explícito e incremento minor; atualização incompatível requer major paralelo e confirmação explícita.
- Gate `npm run release:check` reúne formatação, lint, tipos, contrato, testes e build; a CI o executa depois das migrations.

### Fixed (Auditoria de comunicação plug_agente ↔ plug_server — 2026-07-07)

Correções e melhorias de observabilidade/negociação identificadas no audit
cross-repo de alinhamento hub × agente:

- [`relay_route_response_forwarder.ts`](src/presentation/socket/hub/relay/relay_route_response_forwarder.ts):
  quando o job outbound do relay falha no encode/emit, a hub emite
  best-effort um frame de erro sintético JSON-RPC (`BRIDGE_OUTBOUND_PROCESSING_FAILED`,
  `retryable: true`) para o consumer antes de propagar o erro — evita hang
  silencioso após timeout cancelado.
- Mesmo forwarder: respostas de agente que chegam após timeout da rota
  (`timedOut === true`) agora incrementam
  `plug_socket_relay_late_response_after_timeout_total` (mantém o discard
  existente).
- Gate defensivo de `meta.agent_phases`: o hub remove `meta.agent_phases` do
  payload relay quando o agente **não** negociou `agentPhaseTimings: "v1"`,
  mesmo que o agente envie o campo (complementa o auto-gate agent-side; ver
  ADR 0012).
- [`agent_register.handler.ts`](src/presentation/socket/hub/handlers/agent_register.handler.ts):
  contador de adoção `plug_agent_parallel_batch_dispatch_negotiated_total`
  no registro de agente (visibilidade apenas — dispatch continua 100% no
  agente).
- Métricas novas em [`socket_consumer.metrics.ts`](src/shared/metrics/socket_consumer.metrics.ts)
  - [`socket_agent.metrics.ts`](src/shared/metrics/socket_agent.metrics.ts),
    expostas em [`metrics_renderer.ts`](src/presentation/http/controllers/metrics_renderer.ts).
- Lint: tipo de retorno explícito em
  [`plug_agente_live_server.e2e.test.ts`](tests/e2e/flows/plug_agente_live_server.e2e.test.ts).

**Documentacao:**

- [`docs/plug_agente/communication_sync_plug_agente.md`](docs/plug_agente/communication_sync_plug_agente.md) — tabela de alinhamento atualizada (2026-07-07).
- [`docs/socket/socket_relay_protocol.md`](docs/socket/socket_relay_protocol.md) — late-response, outbound failure sintetico, gate `meta.agent_phases`.
- [`docs/observability/observability.md`](docs/observability/observability.md) — metricas e alertas PromQL novos.

**Tests:**

- Novo [`relay_route_response_forwarder.test.ts`](tests/unit/presentation/socket/hub/relay_route_response_forwarder.test.ts)
  (late-response metric, synthetic error frame, strip/preserve de
  `meta.agent_phases`).
- [`socket_agent.metrics.test.ts`](tests/unit/shared/metrics/socket_agent.metrics.test.ts):
  contador `parallelBatchDispatchNegotiatedTotal`.
- Novo [`agent_register.handler.test.ts`](tests/unit/presentation/socket/hub/agent_register.handler.test.ts):
  adoção de `parallelBatchDispatch` no `agent:register`.
- Caso edge no forwarder: encode sintético também falha → consumer sem resposta,
  métrica `relayOutboundJobFailureNotifiedTotal` permanece em 0.

### Added (E2E: live hub suite — 2026-07-07, commit `c2a37de`)

- Suíte E2E opcional gated por `E2E_LIVE_AGENT_ID` em
  [`tests/e2e/flows/plug_agente_live_server.e2e.test.ts`](tests/e2e/flows/plug_agente_live_server.e2e.test.ts):
  exercita REST/Socket bridge e paginação de `sql.execute` (page + cursor)
  contra um agente real conectado ao hub.

### Fixed (Docs/infra: Swagger UI hardening — 2026-07-06, commit `98eb1d2`)

- Resolve páginas em branco do Swagger UI por conflito CSP/Helmet e race
  condition de `onload`.
- Serve assets versionados via Nginx com `gzip_static`.
- Sincronização automática no install.

### Performance (hub-agent performance plan P0–P5 — 2026-06-24, commit `7742faa`)

- Negociação de `parallelBatchDispatch` no canal agente.
- Health poll scheduler opcional.
- Scripts de baseline/audit de performance.
- Documentação de migração de canal.

### Fixed (Relay unary fast-path — JSON-RPC 2.0 §5 body.id echo)

Resposta ao defeito reportado pelo cliente Colmeia em
`D:\Developer\Flutter\colmeia\docs\server_adjustments\relay_unary_fast_path.md §1`:
a hub estava sobrescrevendo `body.id` da resposta relay com o `requestId`
interno (UUID gerado pela hub), violando JSON-RPC 2.0 §5. No fluxo legado
de 3 eventos isso era contornado pelo mapping em `relay:rpc.accepted`,
mas com `fastPath: true` o consumer ficava sem como rotear a resposta de
volta ao pending — `agent_sql_bridge_e2e_test.dart` ia de **7 s → 278 s**
(3 retries por SQL antes de sobreviver via cache).

**Mudancas:**

- [`rpc_bridge_agent_inbound.ts`](src/presentation/socket/hub/relay/rpc_bridge_agent_inbound.ts):
  novo `shouldEchoClientBodyId` no forwarder; quando `clientRequestId !==
responseId` o bypass `encodeRelayOutboundFrameFromBytes` e sacrificado
  para reescrever `body.id` no payload do agente antes do encode final.
  Helper `resolveOutboundBodyId` aplica a mesma logica nas funcoes
  sinteticas de erro (`createRelayDecodeFailurePayload`,
  `createRelayUnexpectedFailurePayload`,
  `createRelayBatchResponseUnsupportedPayload`) e no caminho de erro de
  capacidade de stream. `correlation_id` continua referenciando o
  `requestId` da hub para diagnostico ops.
- [`rpc_bridge_relay_stream.ts`](src/presentation/socket/hub/relay/rpc_bridge_relay_stream.ts):
  `emitRelayTimeoutResponse` reescreve `body.id` para `clientRequestId`
  quando disponivel — sem isso, consumers em `fastPath: true` nunca
  conseguiam casar o timeout sintetico com o pending original.
- [`rpc_bridge_dispatch_relay.ts`](src/presentation/socket/hub/relay/rpc_bridge_dispatch_relay.ts):
  caminho de erro pos-dispatch (waiters de idempotency) tambem reescreve
  `body.id` para `clientRequestId`.
- [`socket_consumer.metrics.ts`](src/shared/metrics/socket_consumer.metrics.ts) +
  [`metrics_renderer.ts`](src/presentation/http/controllers/metrics_renderer.ts):
  novo counter `plug_socket_relay_body_id_echo_total` para acompanhar
  adocao (deve trackear ~1:1 com respostas relay unary; cai a ~0 se/quando
  a extensao agent-side `clientRequestIdEcho` shipar, Opcao A).

**Documentacao:**

- [`docs/socket_relay_protocol.md`](docs/socket/socket_relay_protocol.md) — secao
  "Correlacao de IDs no relay" atualizada para descrever a reescrita;
  secao "Relay unary fast-path" deixa explicito que `body.id` da resposta
  carrega o `client_request_id`.
- Nova pasta [`docs/plug_agente/`](docs/plug_agente/) orientando o time do
  agente: `README.md` (overview dos 4 itens),
  `01_relay_body_id_echo.md` (motivacao + Opcao B atual + Opcao A
  opcional via negociacao `clientRequestIdEcho` + tres diagramas mermaid
  de sequencia comparando os fluxos),
  `02_no_change_items.md` (itens 1, 2 e 4 — sem mudanca no agente),
  `03_performance_roadmap.md` (oportunidades cross-repo priorizadas por
  impacto/esforco com coluna **Status** rastreavel, incluindo dois bugs
  de defaults divergentes hub × agente).
- Cross-link em [`docs/communication_sync_plug_agente.md`](docs/plug_agente/communication_sync_plug_agente.md)
  apontando para a nova pasta como porta de entrada quando uma mudanca
  no contrato afetar o `plug_agente`.

### Added (relay fast-path observability + deployment knobs)

Complementos ao fix do fast-path:

- Novo env [`SOCKET_RELAY_FAST_PATH_FORBIDDEN`](src/shared/config/env.ts)
  (default `false`): quando `true`, a hub ignora `fastPath: true` em
  envelopes `relay:rpc.request` inbound e forca o fluxo legado de 3
  eventos. Util em deployments com requirements de auditoria /
  compliance que dependem do `relay:rpc.accepted` explicito.
- Novo counter `plug_socket_relay_fast_path_forbidden_total`: incrementa
  quando o env acima trip nega um opt-in de consumer. Permite observar a
  configuracao via Prometheus.
- Novo histograma-pares `plug_socket_relay_body_id_echo_overhead_sum_ms`
  - `_max_ms` + `_avg_ms` (derivado): quantificam o custo CPU da
    reescrita de `body.id` que sacrifica `canBypassReencode`. Pareados com
    `bodyIdEchoTotal`, formam o gate para a futura Opcao A (ver
    [`docs/adrs/0009-client-request-id-echo.md`](docs/adrs/0009-client-request-id-echo.md)).
    Sintetizados em [`rpc_bridge_agent_inbound.ts`](src/presentation/socket/hub/relay/rpc_bridge_agent_inbound.ts)
    via novo helper `observeRelayBodyIdEchoOverhead(elapsedMs)`.
- Novo log estruturado `relay_body_id_rewritten` gated em
  `logger.isLevelEnabled("debug")` para facilitar diagnostico em
  desenvolvimento (zero custo em producao com level=info).

### Added (relay fast-path documentation)

- Novo [`docs/adrs/0009-client-request-id-echo.md`](docs/adrs/0009-client-request-id-echo.md)
  formaliza a Opcao A (negociacao `clientRequestIdEcho: "v1"`) como
  roadmap. Define gates de reabertura, mudancas requeridas em ambos os
  repos, alternativas consideradas (rejeitadas) e criterios de
  aceitacao para o v1.
- [`docs/relay_fastpath_study.md`](docs/studies/relay_fastpath_study.md) atualizado
  com status `SHIPPED` e secao "Resultado" linkando para o cliente
  Colmeia + metricas pos-fix.
- [`docs/socket_relay_protocol.md`](docs/socket/socket_relay_protocol.md) ganhou
  secao "Caso degenerate: consumer sem `id` JSON-RPC" com tabela
  documentando o comportamento esperado em todos os edge cases
  (`id` omitido, `id: null`, numero, string, metodo invalido).
- [`docs/plug_agente/01_relay_body_id_echo.md`](docs/plug_agente/01_relay_body_id_echo.md)
  ganhou tres diagramas mermaid de sequencia (antes, depois Opcao B,
  futuro Opcao A) para acelerar leitura cross-team.

### Added (tests + benchmark)

- Novo cross-module test
  [`tests/unit/presentation/socket/hub/relay_fast_path_body_id_echo.e2e.test.ts`](tests/unit/presentation/socket/hub/relay_fast_path_body_id_echo.e2e.test.ts)
  exercita **handler → dispatch → registries → inbound forwarder** como
  uma chain integrada (sem Socket.IO server, sem Redis). Valida:
  - `rpc:request` ao agente carrega `body.id = hub_uuid` (contrato
    agent-side preservado);
  - `relay:rpc.response` ao consumer carrega
    `body.id = client_request_id` (JSON-RPC 2.0 §5);
  - `bodyIdEchoTotal` incrementa e `bodyIdEchoOverhead*` >= 0;
  - quando `clientRequestId` esta ausente, metrica fica em 0 e o
    fallback usa o `requestId` interno.
- Novos testes em [`relay_rpc_request.handler.test.ts`](tests/unit/presentation/socket/consumers/relay_rpc_request.handler.test.ts)
  cobrindo `SOCKET_RELAY_FAST_PATH_FORBIDDEN`: env on strip-a o flag,
  conta `fastPathForbiddenTotal` e nao conta quando o consumer nao
  pediu fast-path.
- Novo script
  [`scripts/bench-relay-body-id-echo.ts`](scripts/bench-relay-body-id-echo.ts)
  (gated por `BENCH=1`) compara o custo CPU do caminho echo (parse +
  mutate + re-encode) vs o bypass (`encodePayloadFrameFromBytes`) em
  payloads de 1 KB a 1 MB. Resultado tipico medido em dev: +6 µs em
  1 KB (~800%), +56 µs em 10 KB (~84%), +314 µs em 100 KB (~48%),
  +3.77 ms em 1 MB sem gzip. Fornece o numero concreto para o gate de
  reabertura do ADR 0009.

### Fixed (typo na pasta de docs)

- Renomeado `docs/pug_agente/` -> `docs/plug_agente/` (typo na criacao
  da pasta). Todos os comentarios em codigo, testes, CHANGELOG e docs
  atualizados.

### Added (cross-repo sync — entrega `plug_agente` 2026-05-28)

Audit cross-repo confirmou que **6 dos 10 itens** do roadmap
`docs/plug_agente/03_performance_roadmap.md` foram implementados em
uma unica onda no `plug_agente` — commit
[`7923e38c`](https://github.com/cesar-carlos/plug_agente/commit/7923e38c)
(`perf(socket): align agent defaults with hub expectations + ack
coalescing`), ja em `origin/main`, validado com `flutter test` (3017
passed, 0 failed). Itens shippados: **1**
(`enableSocketDeliveryGuarantees=true`), **2**
(`enableSocketStreamingChunks=true`), **3** (coalescing de
`rpc:request_ack` em `rpc:batch_ack`), **6**
(`recommendedStreamPullWindowSize 1→8` + env
`AGENT_STREAM_PULL_WINDOW_RECOMMENDED`), **8** (fix preventivo no
`prepareForSend` preservando `meta.request_id`) e **9** (pre-warm de
schema validators em `TransportSchemaLoader.loadAll()`).

Itens **4** (`meta.agent_phases` — ADR 0012), **5** (`agent.getHealth`
piggyback — ADR 0011) e **7** (`clientRequestIdEcho` — ADR 0009) foram
shippados em 2026-06-24 (hub [`560ef2f`](https://github.com/cesar-carlos/plug_server/commit/560ef2f),
agente [`741b5677`](https://github.com/cesar-carlos/plug_agente/commit/741b5677)).
Apenas o item **10** (brotli) permanece `proposed (no active gate)`
aguardando evidência de banda como gargalo.

Mudancas no hub:

- Nova pagina
  [`docs/plug_agente/04_agent_implementation_status.md`](docs/plug_agente/04_agent_implementation_status.md)
  consolida o relatorio do audit: arquivos tocados no `plug_agente`,
  testes adicionados, instrucoes de validacao em prod, e acoes
  pendentes (commit / push / release / monitoramento de metricas).
- [`docs/plug_agente/03_performance_roadmap.md`](docs/plug_agente/03_performance_roadmap.md)
  atualizado com coluna `Status` reformatada e refs precisas para o
  `04`. Itens nao entregues agora marcados `proposed (no active gate)`
  com gate explicito.
- [`docs/plug_agente/README.md`](docs/plug_agente/README.md) ganhou um
  5o passo no guia de leitura linkando para o `04`.

**Tests:**

- [`tests/unit/presentation/socket/hub/rpc_bridge_agent_inbound.test.ts`](tests/unit/presentation/socket/hub/rpc_bridge_agent_inbound.test.ts)
  novo describe `client_request_id echo (JSON-RPC 2.0 §5 / fast-path)`
  com 3 testes (echo basico, fallback sem `clientRequestId`, echo no
  erro sintetico). Teste existente
  `rejects relay batch rpc responses per consumer without leaking
original payloads` ajustado para validar a reescrita.
- [`tests/unit/presentation/socket/hub/rpc_bridge_relay_stream.test.ts`](tests/unit/presentation/socket/hub/rpc_bridge_relay_stream.test.ts)
  o teste de `emitRelayTimeoutResponse` agora decoda o frame e valida
  que `body.id === clientRequestId` e que `envelope.requestId` continua
  sendo o UUID da hub.

**Compat:**

- Zero mudanca de contrato no canal `/agents`. O agente continua
  recebendo `body.id = hub_uuid` e responde com o mesmo valor. A
  reescrita acontece **so na borda hub→consumer**.
- Para consumers que ja estavam no fluxo de 3 eventos: continua
  funcional. A reescrita simplesmente entrega `body.id` igual ao
  `client_request_id` que o `relay:rpc.accepted` ja indicava — nenhum
  consumer existente quebra.

### Performance (Generous profile — Onda A/B: capacity headroom)

Resposta ao perfil "generoso com os limites": eliminacao de chokepoints de
configuracao detectados pos-Sprints P1-P4 (Redis hardening). O foco e abrir
headroom de **capacidade** sem afrouxar safety nets reais (buffers, queue
caps, rate-limits criticos permanecem ativos).

**Onda A — `.env` apenas (sem mudanca de codigo):**

- **Postgres pool** ([`.env`](.env) `DATABASE_URL`): `connection_limit=15→40`, `pool_timeout=20→45`. Ajustar `max_connections` do Postgres em paralelo.
- **Queue waits** (`SOCKET_RELAY_AGENT_QUEUE_WAIT_MS`, `SOCKET_REST_AGENT_QUEUE_WAIT_MS`): `200→2000` ms. Bursts esperam 2s antes do `503`, evitando retry storm.
- **Outbound overload shedding** (`SOCKET_RELAY_OUTBOUND_OVERLOAD_BACKLOG`, `_P95_MS`): `200/250→0/0`. Desliga shedding por backlog/p95 — buffers e queue caps continuam protegendo.
- **Per-conversation pending** (`SOCKET_RELAY_MAX_PENDING_REQUESTS_PER_CONVERSATION`): `32→256`. Alinhado com `_PER_CONSUMER=1024`.
- **JWT verify cache** (`JWT_VERIFY_CACHE_TTL_MS`, `_MAX_SIZE`): defaults `30s/2k → 120s/20k`. Hits ainda revalidam `exp`.
- **Swagger em producao** (`SWAGGER_ENABLED`): `true→false`. Operadores habilitam temporariamente quando precisam.
- **Profile sync concurrency** (`SOCKET_AGENT_PROFILE_SYNC_MAX_CONCURRENT`): `8→32`. Reconnect storm de ~60 agentes converge mais rapido.
- **Custom publish inflight** (`SOCKET_CUSTOM_EVENT_PUBLISH_MAX_INFLIGHT_PER_SOCKET`): `128→512`. Alinhado com `SOCKET_CONSUMER_MAX_INFLIGHT_PER_SOCKET`.
- **Audit batching** (`SOCKET_AUDIT_BATCH_MAX`, `SOCKET_AUDIT_MAX_QUEUE`): `64/50000→192/200000`. Menos round-trips Prisma; queue absorve stalls.
- **Profile recipients cache** (`SOCKET_CLIENT_AGENT_PROFILE_RECIPIENT_CACHE_TTL_MS`, `_MAX_SIZE`): `10s/5k→30s/15k`. Reduz pressao DB; bounded por revoke.
- **Self profile rate limit** (`REST_AGENTS_SELF_PROFILE_RATE_LIMIT_MAX`): default `20/min → 0` (unlimited).
- **Email outbox poll/batch** (`REGISTRATION_EMAIL_OUTBOX_POLL_INTERVAL_MS`, `_BATCH_SIZE`): `3000/25→1000/100`. Drena bursts de aprovacao mais rapido.

**Onda B — mudancas de codigo:**

- **Email outbox concurrency env-driven**: novo env `REGISTRATION_EMAIL_OUTBOX_WORKER_CONCURRENCY` (default `4` para back-compat). [`registration_email_outbox.service.ts`](src/application/services/registration_email_outbox.service.ts) substitui o `Math.min(4, ...)` hardcoded por `env.registrationEmailOutboxWorkerConcurrency`. Generous profile usa `8`.
- **Room reconcile parallel leave/join**: [`consumer_client_agent_room_reconcile.ts`](src/presentation/socket/hub/scheduling/consumer_client_agent_room_reconcile.ts) calcula `roomsToLeave`/`roomsToJoin` e dispara cada conjunto via `Promise.all`. Antes: ~120 round-trips sequenciais por client por tick para ~60 agentes. Agora: 2 batches paralelos por client.
- **HTTP RED histogram buckets** ([`http_red.metrics.ts`](src/shared/metrics/http_red.metrics.ts)): adicionado `15`, `30` segundos. Tail latency de REST bridge / materialize agora cai em bucket nomeado em vez do implicito `+Inf`.
- **Agent event stream batch size buckets** ([`agent_event_stream_metrics.service.ts`](src/application/services/agent_event_stream_metrics.service.ts)): adicionado `2000`, `5000`. Cobre fan-out de rooms grandes (P1 `appendAgentEventFramesBatch`).

**Tests:**

- [`tests/unit/presentation/socket/hub/relay_outbound_queue.test.ts`](tests/unit/presentation/socket/hub/relay_outbound_queue.test.ts) ajustado: o teste de overload agora pinneja o threshold via `Object.defineProperty` para nao depender da config ativa (que pode ter shedding desligado).
- [`tests/unit/application/services/agent_event_stream_metrics.service.test.ts`](tests/unit/application/services/agent_event_stream_metrics.service.test.ts) cobre os novos buckets `2000`/`5000`.

**Validacao:**

- `tsc --noEmit`: green
- `eslint`: green
- `vitest run`: 1584 passed | 16 skipped (integration sem broker)

### Performance (Redis perf v1 — Sprints P1-P4: hot-path RTT reductions)

- **P1 — Stream fan-out pipelining (`MULTI/EXEC`)**: novo `appendAgentEventFramesBatch` em `src/infrastructure/redis/agent_event_stream.ts` empacota `XADD` (+ `PEXPIRE` opcional) por recipient num único `MULTI/EXEC`, reduzindo `2N` round-trips para **1 RTT** independente da contagem de recipients. `appendAgentEventFrame` continua exposto como wrapper de uma entry. `client_socket_event_publish.service.ts` chama o batch nos 3 modos (`await`/`timeout`/`fire_and_forget`).
- **P1 — Métricas batch**: novos `plug_agent_event_stream_batch_appends_total`, `plug_agent_event_stream_batch_partial_failures_total`, e histograma `plug_agent_event_stream_batch_size_bucket{le}` (buckets 1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, +Inf).
- **P1 — Bench script**: novo `scripts/bench-stream-fanout.ts` (gated por `BENCH=1`) compara legacy concurrent `XADD` vs batch `MULTI/EXEC` para 10/50/200 recipients.
- **P2 — Atomic consume-or-rollback Lua**: novo script `SOCKET_RATE_LIMIT_CONSUME_OR_ROLLBACK_SCRIPT` em `src/infrastructure/redis/socket_rate_limit_redis.ts` retorna `[allowed, used]` num único `EVALSHA`, fundindo o `INCRBY+PEXPIRE` com o `DECRBY+DEL` quando `used > max`. Reduz **deny path de 2 RTTs para 1 RTT** (~50% p95). Pré-loaded via `LuaScriptCache`. O legacy `consume` script e `refundSocketRateLimitRedis` (refund externo pós-validação) ficam intactos.
- **P2 — Métricas atomic rollback**: novo counter `plug_socket_rate_limit_consume_atomic_rollbacks_total` distingue rollbacks atômicos do refund externo.
- **P3.1 — Init Redis paralelo**: `bootstrap()` em `src/server.ts` agora roda os 4 inits independentes (`initRestHttpRateLimitRedis`, `initSocketRateLimitRedis`, `initClientSocketEventPublishIdempotencyRedis`, `initAgentEventStream`) via `Promise.all`. Total wait de boot passa de `Σ(initᵢ)` para `max(initᵢ)` — ganho 2-4× em ambientes degradados onde 1 Redis está unreachable. ADR-0007 documenta a decisão.
- **P3.1 — Shutdown via `Promise.allSettled`**: `closeSocketIoRedisAdapter`, `closeClient...IdempotencyRedis`, `closeAgentEventStream`, `closeRestHttpRateLimitRedis`, `closeSocketRateLimitRedis` rodam concorrentemente; falhas individuais geram warning `redis_module_close_failed` sem bloquear o shutdown geral.
- **P3.2 — fetchSockets dedupe**: `countSocketsInRoom` aceita `captureSockets: true` e expõe `fetchedSockets` no `RoomRecipientCount`. Quando `AGENT_EVENT_STREAM_ENABLED=true`, o publish handler reutiliza os sockets capturados na contagem para extrair `recipientPrincipalIds` (1 cluster-RPC ao invés de 2). Path local-only ainda faz fetchSockets dedicado quando count não pagou a RPC. Novo counter `plug_socket_custom_event_publish_fetch_sockets_dedupes_total`.
- **P4.1 — Histogram bucket binary search**: `redis_command_latency_histogram.ts` substitui scan linear por busca binária no `findBucketIndex`. ~5 comparações → 4 no pior caso para os 11 buckets atuais; cumulativo é mensurável em ambientes high-throughput.
- **P4.2 — Pre-allocated arrays em snapshots**: `histogram.snapshot()` substitui `Array.prototype.map` por arrays pré-alocados (`new Array<T>(buckets.length)`), evitando realocações em cada metrics scrape.
- **P4.3 — Microbench in-process**: novo `scripts/redis-perf-bench.ts` (gated por `BENCH=1`) roda 100k iterations das hot paths (observe, snapshot, boundary lookup) e imprime p50/p95/p99 ns por chamada.
- **Docs**: nova ADR-0007 (parallel Redis init); seção de microbenchmarks em `docs/load_testing.md` com exemplos de uso e sinais de regressão.

### Added (Redis hardening v3 — Sprint 9: Observability + Quick wins)

- **AUTH ping metrics**: novo counter `plug_redis_auth_ping_total{module, outcome="ok|auth_error|other_error"}` em `redis_auth_ping_metrics.service.ts` instrumentado nos 2 factories (`instrumented_redis_client.ts` e `pubsub_instrumented_redis_client.ts`).
- **OpenTelemetry spans para comandos Redis**: novo helper `withRedisSpan` em `src/infrastructure/observability/redis_span.ts` com env `REDIS_OTEL_SPANS_ENABLED=false` (default off). Quando enabled junto com `OTEL_TRACES_ENABLED=true`, comandos hot-path (consume, refund, lock, unlock, extend, xadd) ganham spans nomeados `redis.<module>.<op>` com atributos PII-safe (`redis.module`, `redis.op`, `redis.key.prefix`).
- **Cluster topology validator unit tests**: cobertura unitária completa (`tests/unit/infrastructure/redis/cluster_topology_validator.test.ts`) — standalone short-circuit, cluster com slots iguais e diferentes, error swallowing, edge cases.
- **Spikes index**: novo `docs/spikes/_README.md` com triggers concretos para revisitar os 2 NO-GO existentes; `socket_rate_limit_redis_sliding.ts` ganha JSDoc TODO apontando para os triggers do Sprint 11.
- **Cross-links de docs**: `docs/configuration.md` e `src/infrastructure/redis/README.md` agora apontam para `docs/redis_security.md` e vice-versa.

### Changed (Redis hardening v3)

- **Rename API: `agentId` → `principalId`** nos módulos `agent_event_stream`, `agent_event_stream_cursor` e `agent_event_stream_drain`. Parâmetro positional, então **chamadas existentes funcionam sem mudança**. Logs e mensagens de erro também usam `principalId`. Key prefix `plug_agent_stream:` mantido para back-compat de dados em flight.

### Added (Redis hardening v3 — Sprint 10: Stream evolution)

- **`schemaVersion=1` em frames do stream**: `appendAgentEventFrame` injeta `schemaVersion="1"` em cada XADD; `parseStreamMessage` rejeita versões desconhecidas via `noteAgentEventStreamDropped()`. Frames legacy sem `schemaVersion` são aceitos (back-compat).
- **Consumer groups (opt-in)**: novo env `AGENT_EVENT_STREAM_USE_CONSUMER_GROUPS=false` (default off) + `AGENT_EVENT_STREAM_CONSUMER_GROUP=plug_hub`. Quando ativado, `XGROUP CREATE MKSTREAM` é emitido lazy (BUSYGROUP swallowed); reads via `XREADGROUP GROUP plug_hub <replicaId>` e acks via `XACK`. Cross-replica drain de mesmo principalId fica coordenado.
- **Backpressure dual-mode**: nova env `AGENT_EVENT_STREAM_APPEND_MODE` com 3 modos:
  - `await` (default): publish bloqueia até todos appends resolverem (preserva at-least-once).
  - `timeout`: race contra `AGENT_EVENT_STREAM_APPEND_TIMEOUT_MS=50` por append; publish não espera além do timeout.
  - `fire_and_forget`: appends nunca bloqueiam o publish; falhas só aparecem em métricas/logs.

### Added (Redis hardening v3 — Sprint 11: URL/Topology flexibility)

- **Sentinel/multi-host URL resolver**: novo `src/infrastructure/redis/redis_url_resolver.ts` parseando `redis-sentinel://`, `rediss+sentinel://` e URLs `redis://` com múltiplos hosts. Aplicado em `buildResilientRedisClientOptions` com warning logado uma vez por shape detectado.
- **Read-replica para idempotency `getEntry`**: nova env `REST_SOCKET_EVENT_IDEMPOTENCY_REDIS_READ_URL` (default vazio = primary). Quando set, `getEntry` consulta o réplica enquanto writes (`setEntry`/`acquireLock`/`extendLock`/`releaseLock`) seguem para o primary. Tolerante a lag de replicação porque o re-read pós-lock acontece via primary.
- **Boundary-burst telemetry**: novos counters `plug_socket_rate_limit_window_resets_total` e `plug_socket_rate_limit_window_saturations_total` em `socket_rate_limit_redis_metrics.service.ts`. Sustained `saturations / resets > 0.5` em escopo com `windowMs >= 60s` é o trigger para revisitar a decisão NO-GO do sliding-window (`docs/spikes/sliding_window_rate_limit.md`).

### Added (Redis hardening v3 — Sprint 12: Multi-tenancy + Cluster ops)

- **Multi-tenancy via `REDIS_TENANT_ID`**: nova env opt-in (default vazio = single-tenant; valores `[A-Za-z0-9_-]{1,32}`). Quando set, todos os 5 módulos Redis injetam `<tenantId>` dentro do hash tag (ex: `plug_socket_rl:{plug}:acme:scope:user`), garantindo isolamento hard sem cross-tenant slot collision. Novo helper `redis_key_namespace.ts` centraliza a lógica. ADR-0006 documenta a decisão.
- **Cluster migration runbook**: novo `docs/runbooks/redis_cluster_migration.md` com 5 phases (pre-flight, stage rollout, cutover, rollback, decommission) + checklist de observabilidade.
- **Cluster readiness check CLI**: novo `scripts/redis-cluster-readiness-check.ts` valida `cluster_enabled`, single-slot dos prefixos plug, INCRBY+PEXPIRE, SCRIPT LOAD+EVALSHA e XADD+XLEN antes do cutover. Exit code 0 = ready.

### Added (Redis hardening v2 — Sprint 5: Streams Phase 2 wiring)

- **Backlog cross-replica live**: `client:custom.*` agora persiste cada frame no stream durável por destinatário e drena no `socket:event.subscribe` após reconexão. Default off via `AGENT_EVENT_STREAM_ENABLED=false`. Novo módulo `src/presentation/socket/hub/agent_event_stream_drain.ts` orquestra `getCursor → readBacklog → emit serial com ack → commitCursor → XDEL`. Wiring integrado em `socket.ts` (resolução de `recipientPrincipalIds` via `fetchSockets`) e em `client_socket_event_publish.service.ts` (append after live emit).
- **Cursor persistido**: novo `src/infrastructure/redis/agent_event_stream_cursor.ts` (`get/commit/purge`) com chave `plug_agent_stream_cursor:{plug}:<principalId>` e TTL = `AGENT_EVENT_STREAM_TTL_MS`. Default `"$"` no primeiro connect (skip histórico).
- **Feature flag por principal**: nova env `AGENT_EVENT_STREAM_AGENT_ALLOWLIST` (CSV) permite rollout gradual; vazio = todos.
- **Drain ack timeout**: nova env `AGENT_EVENT_STREAM_DRAIN_ACK_TIMEOUT_MS=5000`. Frames sem ack ficam no stream para próxima reconexão.
- **Integration test**: novo `tests/integration/agent_event_stream_backlog.integration.test.ts` exercita ciclo append → read → ack → cursor com Redis real (skipa sem broker).

### Added (Redis hardening v2 — Sprint 6: Performance + Refactor)

- **Lua single-round-trip consume**: `consumeSocketRateLimitRedis` agora executa `INCRBY` + `PEXPIRE` condicional em um único EVAL (`SOCKET_RATE_LIMIT_CONSUME_SCRIPT`). Reduz round-trips em ~50% no hot-path. Spike a/b mantido em `scripts/socket-bridge-load-test.mjs`.
- **`LuaScriptCache`**: novo `src/infrastructure/redis/lua_script_cache.ts` pré-carrega scripts via `SCRIPT LOAD` no `onConnected` e usa `EVALSHA` com fallback `NOSCRIPT`. Aplicado em `socket_rate_limit_redis` (consume + refund) e `client_socket_event_publish_idempotency_redis` (release_lock + extend_lock).
- **`createPubSubInstrumentedRedisClients`**: novo factory para o par `pub` + `sub.duplicate()` em `src/infrastructure/redis/pubsub_instrumented_redis_client.ts`. `socket_io_redis_adapter` consome o factory removendo ~80 LOC de cerimônia.
- **README do diretório Redis**: `src/infrastructure/redis/README.md` com diagrama dos 5 módulos e quando usar cada factory.
- **Type guard `xRead`**: substituiu o `type assertion` em `agent_event_stream.ts` por um `isXReadStreamBatch` reutilizável.

### Spikes documentados (NO-GO)

- **Sliding-window rate-limit**: `src/infrastructure/redis/socket_rate_limit_redis_sliding.ts` (não wired). Decisão NO-GO em `docs/spikes/sliding_window_rate_limit.md` — memória ~80× a do fixed-window e nenhum incidente de boundary-burst observado em 30 dias.
- **RedisClientPool**: análise em `docs/spikes/redis_client_pool.md`. NO-GO — node-redis@5 já multiplexa comandos; pool não reduz p95 sob nosso workload (sem comandos blocking).

### Added (Redis hardening v2 — Sprint 7: Security + Operability)

- **AUTH ping pós-connect**: `instrumented_redis_client.ts` e `pubsub_instrumented_redis_client.ts` executam `client.ping()` após `connect()` e abortam boot em produção se a resposta indica `WRONGPASS`/`NOAUTH`. Fora de produção, falhas autenticáveis logam `*_post_connect_ping_failed` e seguem.
- **Cluster topology validator**: novo `src/infrastructure/redis/cluster_topology_validator.ts` chamado de cada `init()` (best-effort, no-op em standalone). Valida via `CLUSTER INFO` + `CLUSTER KEYSLOT` que prefixos `{plug}` mapeiam ao mesmo slot; loga `*_cluster_topology_crossslot` quando detecta inconsistência.
- **`GET /health/redis`**: novo controller `health_redis.controller.ts` retornando estado por módulo (`adapter`, `socketRateLimit`, `restRateLimit`, `idempotency`, `agentEventStream`). 200 quando todos `active||skipped`, 503 caso contrário. Útil para readiness probes diferenciadas.
- **Chaos integration test**: `tests/integration/redis_chaos.integration.test.ts` mata clientes do broker mid-flight via `CLIENT KILL` e valida que watchdog pára de renovar, publish termina graciosamente, sem `unhandledRejection`. Gated em `INTEGRATION_REDIS_CHAOS_TESTS_ENABLED=true`.
- **Limpeza**: removidos arquivos órfãos `src/shared/config/env_schema_{infra,socket,http}.ts` (não importados em lugar nenhum desde a centralização em `env.ts`).

### Added (Redis hardening v2 — Sprint 8: Docs + Observability)

- **Quantis explícitos**: `redis_command_latency_histogram` agora calcula `p50Ms/p95Ms/p99Ms` por interpolação linear nos buckets. Renderer emite `plug_*_command_duration_ms_p50/p95/p99` para dashboards lightweight sem `histogram_quantile()` PromQL.
- **Grafana dashboard**: novo `docs/grafana/redis_dashboard.json` com 14 painéis (connection state stat-tiles, latency p95 por op, fallback rate por módulo, circuit state, tracked keys, stream backlog flow). Importável em Grafana 10.x.
- **Alerting rules**: novo `docs/observability/alerts/redis.yml` com 8 regras Prometheus cobrindo adapter down (critical), rate-limit circuit open (warning), latency p95 alta (warning), fallback events (warning), stream dropped (critical), stream fallback (critical), tracked keys saturation (warning).
- **ADRs**: novo diretório `docs/adrs/` com 5 documentos (`0001-fail-open-default`, `0002-hash-tag-prefix`, `0003-streams-vs-pubsub`, `0004-circuit-breaker-thresholds`, `0005-instrumented-redis-client-factory`).
- **Capacity planner CLI**: `scripts/redis-capacity-planner.ts` calcula memória steady-state e burst do agent_event_stream a partir de `agents`, `max-len`, `avg-frame-bytes`, `ttl-hours`, `active-fraction`. Recomenda `maxmemory` e eviction policy.

### Changed (Redis hardening v2)

- **`PublishConsumerSocketEventResult` ganha `recipientPrincipalIds?: ReadonlyArray<string>`**: handlers do sink podem retornar a lista de principalIds locais (resolvida apenas quando streams ativo). Compatível com handlers existentes (campo opcional, agregação faz Set-merge cross-handler).
- **Redis envs convencionadas**: `docs/configuration.md` documenta o contrato "vazio = desligado" para todos os 5 módulos Redis e centraliza o tuning compartilhado (`REDIS_DEFAULT_*`, `STRICT_REDIS_AUTH`).

### Added (Redis hardening)

- **Redis Streams para entrega at-least-once cross-replica (opt-in, default off)**: novo `src/infrastructure/redis/agent_event_stream.ts` (XADD com `MAXLEN ~ N` + `PEXPIRE` por append, XREAD desde `lastSeenStreamId`, XDEL para ack), metrics service `agent_event_stream_metrics.service.ts` (counters + histograma `append/read/ack/trim`). Novas envs `AGENT_EVENT_STREAM_REDIS_URL`, `AGENT_EVENT_STREAM_ENABLED=false`, `AGENT_EVENT_STREAM_MAX_LEN=1000`, `AGENT_EVENT_STREAM_TTL_MS=86400000`, `AGENT_EVENT_STREAM_BACKLOG_MAX_ENTRIES=500`. Lifecycle integrado em `server.ts`. Wiring no publish/connect (Phase 2) documentado em `docs/redis_streams_agent_backlog.md`.
- **Redlock-style watchdog**: idempotency lock NX/PX agora pode ser estendido em-flight via Lua compare-and-pexpire (`extendLock`). Nova env `REST_SOCKET_EVENT_IDEMPOTENCY_REDIS_LOCK_RENEWAL_MS` (default `0` = legacy fixed-TTL). Quando > 0, `executeClientSocketEventPublish` arma `setInterval` que renova o lock até o publish concluir. Metrica `plug_socket_custom_event_idempotency_redis_lock_extensions_total` + bucket `op="extend"` no histograma de latencia.
- **STRICT_REDIS_AUTH (production guard)**: nova env (default `false`); quando `true` e `NODE_ENV=production`, `env.ts` recusa boot se qualquer `*_REDIS_URL` usar `redis://` sem password. Aceita `rediss://` (TLS) ou `redis://default:<password>@host`. Documentado em `docs/redis_security.md`.

### Changed (Redis hardening)

- **Redis client resilience**: novo helper `src/infrastructure/redis/redis_client_options.ts` aplica `socket.connectTimeout` e `socket.reconnectStrategy` (capped exponential backoff) a todos os 4 modulos Redis (`socket_io_redis_adapter`, `socket_rate_limit_redis`, `rest_rate_limit_redis`, `client_socket_event_publish_idempotency_redis`). Novas envs `REDIS_DEFAULT_CONNECT_TIMEOUT_MS=5000`, `REDIS_DEFAULT_RECONNECT_BASE_MS=200`, `REDIS_DEFAULT_RECONNECT_MAX_MS=5000`. Adapter Socket.IO mantem suas envs `SOCKET_IO_REDIS_ADAPTER_RECONNECT_BASE_MS/MAX_MS` para back-compat.
- **Redis hash tag (cluster-ready)**: prefixos das chaves de rate-limit e idempotency passam a usar `{plug}` para co-localizar slots em Redis Cluster: `plug_socket_rl:{plug}:<scope>:<key>`, `plug_rl:{plug}:<scope>:`, `plug_socket_event_idem:{plug}:<digest>`, `plug_socket_event_idem_lock:{plug}:<digest>`. **Migracao destrutiva** — contadores de rate-limit em janela activa e entradas de idempotency com TTL pendente nao sao migrados (efeito tipico: 1 minuto de janela perdida; idempotency keys repetidas durante o deploy podem produzir 2 publishes). Adapter Socket.IO (`SOCKET_IO_REDIS_ADAPTER_KEY`) nao foi alterado.
- **Tracked keys gauge sem GC spike**: `socket_rate_limit_redis_metrics.service.ts` substitui `Set<string>` ilimitado (clear de 10k strings na mudanca de geracao) por `Map<string, number>` com janela de 60 s e cap de 5000. Snapshot expoe `trackedKeysWindowSize` (gauge) e `trackedKeysSeenTotal` (counter monotonico) — antes `trackedKeysApprox`. Atualiza `metrics_renderer.ts` (`plug_socket_rate_limit_redis_tracked_keys_window_size`, `_seen_total`).
- **Latency histograms (per-command)**: novo `redis_command_latency_histogram.ts` (buckets 1ms..5s) instrumenta os 5 modulos Redis em `try/finally` com `performance.now()`. Novas metricas Prometheus: `plug_rest_http_rate_limit_redis_command_duration_ms_*`, `plug_socket_rate_limit_redis_command_duration_ms_*{op="consume|refund"}`, `plug_socket_io_redis_adapter_connect_duration_ms_*`, `plug_socket_custom_event_idempotency_redis_command_duration_ms_*{op="get|set|lock|unlock|extend"}`, `plug_agent_event_stream_command_duration_ms_*{op="append|read|ack|trim"}`. Atende `observe-metrics` rule.
- **Cerimonia de cliente Redis consolidada**: novo `instrumented_redis_client.ts` encapsula `createClient` resiliente + listeners `error`/`end`/`ready` + generation token + fallback handler. `socket_rate_limit_redis`, `rest_rate_limit_redis`, `client_socket_event_publish_idempotency_redis` e `agent_event_stream` passam a usar o factory; `socket_io_redis_adapter` mantem implementacao propria por causa do par `pub`+`sub.duplicate()` e backoff customizado.

### Docs

- **Redis Streams (at-least-once)**: novo `docs/redis_streams_agent_backlog.md` com arquitetura, capacity planning (formula `agentes × MAX_LEN × frame_size`), trade-offs vs pub/sub-only, e roadmap Phase 2 para wiring no publish/connect.
- **Observability metrics**: `docs/observability.md` lista os novos histogramas de latencia (`p95` PromQL pronto), `tracked_keys_*`, e o bloco completo `plug_agent_event_stream_*`.
- **Redis security checklist**: novo `docs/redis_security.md` com guidance de auth/TLS, ACL, network isolation, eviction policies, observability. `.env.example` linka o documento nas 4 secoes Redis.
- **Performance tuning (config)**: `.env.example` e `docs/configuration.md` documentam TTLs recomendados para staging/prod (`SOCKET_CONSUMER_AGENT_ACCESS_SNAPSHOT_TTL_MS=15000`, `SOCKET_CLIENT_AGENT_PROFILE_RECIPIENT_CACHE_TTL_MS=10000`, sweeps opcionais `120000` ms) com trade-offs staleness vs carga na BD; cross-link a metricas em `docs/observability.md`.
- **Limpeza de configuração**: removidas env órfãs `REST_ME_AGENTS_POST_RATE_LIMIT_*` (rota `POST /api/v1/me/agents` removida); `.env` local sincronizado. `docs/configuration.md` — secção de ajuste para `SOCKET_CONSUMER_MAX_INFLIGHT_PER_SOCKET` (inclui `relay:conversation.start` na tabela de guards).
- **Socket client SDK — PayloadFrame migration**: `docs/socket_client_sdk.md` documenta decode de `agents:command_response`, `agents:command_stream_*` e `agents:stream_pull_response`; shims `SOCKET_AGENTS_COMMAND_COMPAT_MODE`, `SOCKET_AGENTS_STREAM_PULL_COMPAT_MODE` e `SOCKET_CONNECTION_READY_COMPAT_MODE` (remocao `2026-09-30`); consumer idle timeout (eventos significativos vs trafego hub→consumer); cross-links a `docs/configuration.md` e `docs/observability.md`.
- **Socket audit (operacao)**: `docs/configuration.md` documenta idle enforcement (`SOCKET_AGENT_IDLE_*`, `SOCKET_CONSUMER_IDLE_*`, `SOCKET_RELAY_CONVERSATION_*`), shim `SOCKET_AGENTS_COMMAND_COMPAT_MODE` e comportamento de `SOCKET_AUTH_REQUIRED` em test vs producao; `docs/observability.md` inclui metricas `plug_agent_idle_timeout_disconnect_total`, `plug_consumer_idle_timeout_disconnect_total`, `plug_socket_relay_conversations_expired_total`, `plug_socket_engine_connection_errors_total`, `plug_socket_namespace_adapter_errors_total`, `plug_socket_namespace_socket_errors_total` com exemplos PromQL e alertas sugeridos.

### Changed

- **Observabilidade — amostragem de metricas Socket (hot path)**: `SOCKET_METRICS_SAMPLE_RATE` (defeito `1`) aplica amostragem probabilistica com escalonamento apenas a contadores de alta frequencia no relay/stream hub (`plug_socket_relay_chunks_forwarded_total`, `plug_socket_relay_chunks_buffered_total`, `plug_socket_relay_stream_pulls_total`). Erros, seguranca e limites mantêm contagem exacta. Helper `shouldSampleMetric` / `sampledMetricDelta` em `src/shared/metrics/metrics_sample.ts`. Documentado em `.env.example` e `docs/configuration.md`. Testes: `metrics_sample.test.ts`.

- **Socket.IO / Redis adapter tuning (config)**: novas env `SOCKET_IO_REDIS_ADAPTER_KEY`, `SOCKET_IO_REDIS_ADAPTER_REQUESTS_TIMEOUT_MS`, `SOCKET_IO_REDIS_ADAPTER_PUBLISH_ON_SPECIFIC_RESPONSE_CHANNEL`, `SOCKET_IO_REDIS_ADAPTER_CONNECT_TIMEOUT_MS`, `SOCKET_IO_REDIS_ADAPTER_RECONNECT_BASE_MS`, `SOCKET_IO_REDIS_ADAPTER_RECONNECT_MAX_MS` e `SOCKET_IO_UPGRADE_TIMEOUT_MS` (Engine.IO); defaults preservam comportamento actual (`@socket.io/redis-adapter` + backoff 1s/30s). Codigo: `env.ts`, `socket_io_redis_adapter.ts`, `socket.ts`. Testes: `socket_io_tuning.test.ts`, `socket_io_redis_adapter.test.ts`. Docs: `.env.example`, `docs/configuration.md`.

- **Desempenho — PayloadFrame compress min (P2)**: `PAYLOAD_FRAME_COMPRESS_MIN_BYTES` (defeito **4096**) aplica limiar global em `encodePayloadFrame` e `encodePayloadFrameBridge`: frames com JSON UTF-8 abaixo deste tamanho usam `cmp: none`, evitando `gzipSync`/base64 em payloads pequenos (hot path continua com `encodePayloadFrameHotPath`). Documentado em `docs/configuration.md` e `.env.example`. Testes: `payload_frame_compression.test.ts`.
- **Socket `agents:stream_pull` PayloadFrame migration (P1)**: outbound `agents:stream_pull_response` passa a usar `PayloadFrame` por defeito no namespace `/consumers` (hot-path encode); inbound `agents:stream_pull` aceita plain JSON (legado) e `PayloadFrame` durante a transicao. Shim independente `SOCKET_AGENTS_STREAM_PULL_COMPAT_MODE=raw_json` restaura outbound plain JSON; aviso de arranque quando a data de remocao (`2026-09-30`) tiver passado (`warnIfAgentsStreamPullLegacyCompatExpired`). Codigo: `agents_stream_pull_wire.ts`, `agents_stream_pull.handler.ts`, `agent_bridge_parity.ts` (`agentsStreamPullWireMigration`), `env.ts`, `server.ts`. Testes: `agents_stream_pull_wire.test.ts`, `agents_stream_pull.handler.test.ts`, `socket_consumer_plain_json.contract.test.ts`, `agent_bridge_parity.contract.test.ts`, `socket.integration.test.ts`.
- **Socket `agents:command` PayloadFrame migration (Agent 1)**: outbound `agents:command_response` e `agents:command_stream_*` passam a usar `PayloadFrame` por defeito no namespace `/consumers`; inbound `agents:command` aceita plain JSON (legado) e `PayloadFrame` durante a transicao. Shim `SOCKET_AGENTS_COMMAND_COMPAT_MODE=raw_json` restaura outbound plain JSON; aviso de arranque quando a data de remocao (`2026-09-30`) tiver passado (`warnIfAgentsCommandLegacyCompatExpired`). Codigo: `agents_command_wire.ts`, `agents_command.handler.ts`, `agent_bridge_parity.ts` (`agentsCommandWireMigration`), `env.ts`, `server.ts`. Testes: `agents_command_wire.test.ts`, `agents_command.handler.test.ts`, `socket_consumer_plain_json.contract.test.ts`, `agent_bridge_parity.contract.test.ts`.
- **Socket hub (`socket.ts`) — consumer wiring extract (Agent 2)**: lifecycle de connect/disconnect e registo de eventos do namespace `/consumers` (`agents:command`, `agents:stream_pull`, `relay:*`, `socket:event.*`) movem-se para `register_consumer_socket_handlers.ts`; `socket.ts` fica como orquestrador fino. Preserva gates de inflight/overload, rate limits e passagem de envelopes relay pre-validados aos handlers.
- **Socket audit — performance P3 (selective consumer idle touch)**: `consumerRegistry.touch` deixa de correr em todo o trafego inbound via `onAny`; apenas eventos de actividade significativa (`agents:command`, `agents:stream_pull`, `relay:conversation.start/end`, `relay:rpc.request`, `relay:rpc.stream.pull`, `socket:event.subscribe/unsubscribe/publish`) refrescam `lastSeenAt`. Chunks/respostas relay reflectidas e trafego hub→consumer de alta frequencia nao reiniciam o relogio idle. Codigo: `consumer_idle_touch_events.ts`, `register_consumer_socket_handlers.ts`. Testes: `consumer_idle_touch_events.test.ts`.
- **Socket audit — idle enforcement & limits (C3)**: sweeps periodicos desligam sockets `/agents` registados inactivos (`SOCKET_AGENT_IDLE_TIMEOUT_MS`, `SOCKET_AGENT_IDLE_SWEEP_INTERVAL_MS`; metrica `plug_agent_idle_timeout_disconnect_total`) e `/consumers` ligados inactivos (`SOCKET_CONSUMER_IDLE_TIMEOUT_MS`, `SOCKET_CONSUMER_IDLE_SWEEP_INTERVAL_MS`; `app:error` `CONSUMER_IDLE_TIMEOUT` antes do disconnect; metrica `plug_consumer_idle_timeout_disconnect_total`). `relay:conversation.start` passa a respeitar o inflight gate por socket (`tryAcquireSocketInflightSlot` / `releaseSocketInflightSlot`). Codigo: `agent_registry.ts`, `agent_idle_timeout_scheduler.ts`, `consumer_registry.ts`, `consumer_idle_timeout_scheduler.ts`, `relay_conversation_start.handler.ts`, `env.ts`, `server.ts`, `socket.ts`, `socket_agent.metrics.ts`, `socket_consumer.metrics.ts`, `metrics.controller.ts`. Testes: `agent_registry.test.ts`, `agent_idle_timeout_scheduler.test.ts`, `consumer_registry.test.ts`, `consumer_idle_timeout_scheduler.test.ts`, `relay_conversation_start.handler.test.ts`.
- **Socket audit — performance P4 (profile push coalescing & access snapshot cache)**: push `client:agent.profile.updated` usa coalescing **trailing** por `agentId` (uniao de `changed_fields`, versao mais alta, um unico `encodePayloadFrameHotPath`/`emit` por rajada) em `consumer_client_agent_room_reconcile.ts`. Guard `assertConsumerSocketAgentAccess` suporta cache per-socket+agente via `SOCKET_CONSUMER_AGENT_ACCESS_SNAPSHOT_TTL_MS` (defeito `0`) para omitir `assertPrincipalAccess` e joins redundantes na mesma sessao ate expirar o TTL; conta activa continua a ser validada em cada evento. Testes: `consumer_client_agent_room_reconcile.test.ts`, `consumer_socket_guard.test.ts`. Docs: `configuration.md`, `.env.example`.
- **Socket audit — performance & consumer polish (C4)**: push de perfil de agente para consumers (`consumer_client_agent_room_reconcile.ts`) usa `encodePayloadFrameHotPath` (sem `gzipSync` no hot path). Lifecycle consumer connect/disconnect regista em `INFO` em producao (alinhado ao agente). Envelopes relay pre-validados em `socket.ts` passam dados parseados aos handlers (`relay_conversation_start`, `relay_rpc_request`, `relay_rpc_stream_pull`), eliminando validacao Zod duplicada.
- **Socket hub core (`socket.ts`)**: extrai modulos focados em `presentation/socket/hub/` (`custom_socket_event_distributed_count_circuit`, `consumer_client_agent_room_reconcile`, `socket_hub_error_handlers`); `socketServerStates` passa de `WeakMap` para `Map`; lifecycle de agente (`connect`/`register`/`disconnect`) regista sempre em `INFO`; `SocketData.capabilities` tipado via `AgentRegisterPayload`; metricas `hubErrors` em `getSocketMetricsSnapshot`; handlers para `io.engine` `connection_error` e erros de namespace/adapter/socket.

### Fixed

- **P4 — invalidação de snapshot de acesso consumer**: revogação de acesso client→agente limpa o cache per-socket `agentAccessSnapshots` via `invalidateConsumerClientAgentAccessSnapshots` (hook `onAccessRevoked`, alinhado a `invalidateAccessCache`); desativação de agente limpa snapshots do `agentId` em todos os sockets `/consumers` via `invalidateConsumerAgentAccessSnapshotsByAgentId` (hook `onAgentDeactivated`, alinhado a `invalidateAccessCacheForAgent`); bloqueio de conta user limpa `AGENT_ACCESS_CACHE_*` / `AGENT_REGISTER_BIND_CACHE_*` via `invalidateAccessCacheForUser` e snapshots per-socket na room `consumer:principal:user:{userId}` via `invalidateConsumerUserAccessSnapshots` (`AuthService.adminSetUserStatus`). `.env` local sincronizado com variáveis P1–P4 em falta.

- **Relay lifecycle (idle expiry, Workstream C1)**: o sweep de conversas inactivas emite `relay:conversation.ended` com `reason: expired` ao **agente** ligado (antes so ao consumer), limpa idempotencia da conversa explicitamente, e `relay:conversation.end` deixa de emitir quando o socket ja nao esta ligado. Codigo: `rpc_bridge_lifecycle.ts`, `socket.ts`, `relay_conversation_end.handler.ts`. Testes: `socket_disconnect_cleanup.test.ts`, `rpc_bridge_lifecycle.test.ts`, `relay_conversation_end.handler.test.ts`.
- **Socket audit — contratos / correlacao (Workstream C2)**: erros em `agents:command` incluem `requestId` no envelope `agents:command_response` quando o comando JSON-RPC tem `id` correlacionavel; `agents:stream_pull` valida `consumerSocketId` via `prepareLegacyAgentStreamPull` antes do guard de acesso na BD (alinhado a `rpc_bridge_stream_pull.ts`). Testes de contrato: `socket_consumer_plain_json.contract.test.ts`.
- **`relay:conversation.ended`**: respostas a `relay:conversation.end` incluem `requestId` no envelope canonico quando o cliente envia correlacao.

- **Socket audit — seguranca (Agent 1)**: `SOCKET_AUTH_REQUIRED=false` so permite handshakes anonimos em `/agents` com `NODE_ENV=test`; producao aborta o bootstrap se a flag estiver desligada; arranque emite `WARN` `socket_agent_auth_bypass_*`. Codigo: `socket_namespace_auth.middleware.ts`, `env.ts`, `log_socket_auth_bootstrap_hints.ts`, `server.ts`. Testes: `socket_namespace_auth.middleware.test.ts`, `log_socket_auth_bootstrap_hints.test.ts`.

- **Socket standards / contratos (auditoria)**: excecao legada plain-JSON documentada para `agents:command` / `agents:command_response` (`agentsCommandPlainJsonWireException` em `agent_bridge_parity.ts`, nota em `agents_command.handler.ts`); aviso de arranque quando a data de remocao do shim `connection:ready` raw_json (`2026-09-30`) tiver passado (`warnIfConnectionReadyLegacyCompatExpired`). Testes de contrato: `socket_agent_plain_json.contract.test.ts` (`agent:register_error`, `agent:session.superseded`), `agent_bridge_parity.contract.test.ts`, `connection_ready_handshake.test.ts`.

- **Socket audit — performance (Agent 3)**: `encodePayloadFrameHotPath` (`PAYLOAD_FRAME_HOT_PATH_ENCODE_OPTIONS`) evita `gzipSync` em frames de alta frequência hub→agente; `rpc:stream.pull` (`rpc_bridge_stream_pull.ts`, `rpc_bridge.ts`), `agent:capabilities` e `hub:heartbeat_ack` (`socket.ts`) passam a usar este helper. `rpc:response` invoca o ack Socket.IO logo após decode/validação (ack-then-process), antes do relay outbound, para reduzir retransmissões do agente. Testes: `payload_frame_compression.test.ts`, `rpc_bridge_agent_inbound.test.ts`.
- **Pub/sub `client:custom.*` — metricas e quotas**: `noteCustomSocketEventPublishRejected` deixa de ser chamado em duplicado no `catch` de `socket:event.publish` apos `executeClientSocketEventPublish` (o service ja contabiliza conflito de idempotencia, falha do sink e fingerprint); falha ao codificar `PayloadFrame` no fan-out local mapeia-se a `503` / `SERVICE_UNAVAILABLE` com `details.retry_after_ms`; teto de serializacao de idempotencia tambem incrementa `publish_rejected_total`. REST: `POST .../socket-events` usa `express-rate-limit` com `skipFailedRequests` e `requestWasSuccessful` = `statusCode < 500` para nao manter o hit da janela em respostas **5xx** (alinhado ao refund do rate limit Socket). Codigo: `client_socket_event_publish.service.ts`, `client_socket_event_publish_idempotency_serialization.ts`, `custom_socket_event_publish.handler.ts`, `rate_limit.middleware.ts`, `socket.ts`. Testes: `custom_socket_event_publish.handler.test.ts`, `client_socket_event_publish_idempotency_serialization.test.ts`, `client_socket_event_publish.service.test.ts`. Docs: `configuration.md`, `api_rest_bridge.md`, `observability.md`.

- **Pub/sub `client:custom.*` / `socket:event.publish` — refund de rate limit**: documentacao da politica em `shouldRefundSocketCustomEventPublishRateLimit`; refund apos falha do `execute` envolve-se em `try/catch` com `WARN` `client_socket_event_publish_rate_limit_refund_failed` para nao substituir o ack pelo erro do refund. Codigo: `custom_socket_event_publish.handler.ts`. Testes: `custom_socket_event_publish.handler.test.ts`. Docs: `socket_relay_protocol.md`.

- **Pub/sub `client:custom.*` — investigacao (retry, sink, docs)**: `503` por teto `REST_SOCKET_EVENT_IDEMPOTENCY_SERIALIZATION_MAX_KEYS` inclui `details.retry_after_ms` = `REST_SOCKET_EVENT_FANOUT_RETRY_AFTER_MS` (header HTTP `Retry-After` quando aplicavel); `publishConsumerSocketEvent` sem handler registado regista **um** `WARN` `consumer_socket_event_publish_sink_missing` (com `eventName` / `clientId`) e volta a avisar depois de um handler ter sido registado e removido; documentacao actualizada (TTL `0` vs retries sequenciais, eviction do store por insercao, OpenAPI `503`, SDK, observabilidade, `api_rest_bridge`). Codigo: `client_socket_event_publish_idempotency_serialization.ts`, `consumer_socket_event_sink.ts`. Testes: `consumer_socket_event_sink.test.ts`, `client_socket_event_publish_idempotency_serialization.test.ts`.

- **Pub/sub `client:custom.*` — fila de idempotencia (memoria)**: entradas do mapa de serializacao por `(clientId, idempotencyKey)` sao removidas quando a cadeia de promessas termina (evita crescimento sem limite com chaves unicas); env opcional `REST_SOCKET_EVENT_IDEMPOTENCY_SERIALIZATION_MAX_KEYS` (`0` = sem teto) rejeita novas chaves **distintas** em excesso com `503` / `SERVICE_UNAVAILABLE` ate libertar slots; metricas `plug_socket_custom_event_publish_idempotency_serialization_tracked_keys` (gauge) e `plug_socket_custom_event_publish_idempotency_serialization_cap_rejected_total`. Codigo: `client_socket_event_publish_idempotency_serialization.ts`, `env.ts`, `socket_consumer.metrics.ts`, `metrics.controller.ts`, OpenAPI `client_socket_events.routes.ts`. Testes: `client_socket_event_publish_idempotency_serialization.test.ts`.

- **Pub/sub `client:custom.*` — idempotencia, ACKs e metricas**: fila in-process por `(clientId, idempotencyKey)` evita emissao dupla em concorrencia antes do cache; `REST_SOCKET_EVENT_IDEMPOTENCY_TTL_MS=0` documentado como “sem armazenamento de replay”; fingerprint e limite de payload tratam `JSON.stringify` falhavel com `400` / `VALIDATION_ERROR`; `socket:event.subscribed` / `socket:event.unsubscribed` incluem `alreadySubscribed` e `wasSubscribed`; metrica `plug_socket_custom_event_subscription_forbidden_total` para `403` em subscribe/unsubscribe (deixa de contar em `subscription_rejected_total`). Codigo: `client_socket_event_publish_idempotency_serialization.ts`, `client_socket_event_publish.service.ts`, `client_socket_event_idempotency_store.ts`, `custom_socket_event_subscription.handler.ts`, `socket_consumer.metrics.ts`, `metrics.controller.ts`. Testes e docs actualizados.

- **Pub/sub `client:custom.*` — seguranca e operacao**: `socket:event.subscribe` / `socket:event.unsubscribe` restringem-se a principals **Client** (`403` antes do rate limit de controlo); `503` por fan-out local (`REST_SOCKET_EVENT_MAX_RECIPIENTS`) usa `REST_SOCKET_EVENT_FANOUT_RETRY_AFTER_MS` (por defeito `2000 ms`) em `retry_after_ms`, independente da janela de rate limit REST; `refundSocketRateLimitRedis` passa a um **EVAL** atomico (evita `DECRBY` aplicado e `DEL` a falhar seguido de retry que decrementava duas vezes); metricas Prometheus `plug_socket_consumer_client_agent_room_grant_*` para tentativas de `grantClientAccess`, joins bem-sucedidos e falhas. Codigo: `custom_socket_event_subscription.handler.ts`, `socket.ts`, `socket_rate_limit_redis.ts`, `env.ts`, `socket_consumer.metrics.ts`, `metrics.controller.ts`. Testes: `custom_socket_event_subscription.handler.test.ts`, `socket_rate_limit_redis.test.ts`. Docs: `socket_relay_protocol.md`, `socket_client_sdk.md`, `configuration.md`, `scaling_and_roadmap.md`, `observability.md`, `.env.example`.

- **Handshake `/agents`**: o hub entra na sala de identidade `agent:principal:{JWT sub}` **antes** de emitir `connection:ready`, alinhando o fluxo ao namespace `/consumers`. Teste de contrato: `tests/integration/socket.integration.test.ts` (_should have joined agent:principal room when connection:ready fires_). Documentação: `docs/api_rest_bridge.md` (_Erros e fases do handshake Socket_), `docs/migracao_plug_agente_namespaces.md`, `docs/README.md`, `docs/PROJECT_OVERVIEW.md`, `docs/configuration.md` (`SOCKET_AUTH_REQUIRED`), `docs/socket_client_sdk.md` (nota de capacidade em salas `consumer:client-agent:*`).
- **`agent:register` performance / fiabilidade**: (1) rate limit de `agent:register` corre **antes** de `bindOwnershipOnRegister`, reduzindo carga na BD em rajadas; (2) limite em janela deslizante passa a **podar** timestamps expirados ao rejeitar e liberta buckets quando a janela esvazia; (3) cache opcional `AGENT_REGISTER_BIND_CACHE_*` para omitir trabalho repetido de stub do catálogo + `bindIfUnbound` após `assertOwnershipEligible`, invalidado com `invalidateAccessCache*` / `invalidateAccessCacheForAgent`; documentação de **multi-réplica** na secção de validação de registo em `docs/configuration.md`. Testes: `agent_register_rate_limit.test.ts`, `agent_access_bind_cache.test.ts`.
- **CI (GitHub Actions)**: `actions/checkout@v5` e `actions/setup-node@v5`; removido `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24`. Servico **PostgreSQL 16** com healthcheck e passo `npx prisma migrate deploy` antes de `npm run test`, para `DATABASE_URL` de CI corresponder a uma BD real e as integracoes Prisma nao ficarem a `return` cedo por BD indisponivel.

- **REST / Socket `agents:command` — agente catalogado sem socket `/agents`**: pedidos com JSON-RPC `id` correlacionavel passam a responder com **HTTP 200** (REST) ou `agents:command_response` com `success: true` (Socket) e corpo normalizado `error.code: -32000`, `message: agent_offline`, `data.reason: agent_disconnected_at_dispatch` (antes **503** / `SERVICE_UNAVAILABLE`). Comandos **apenas notification** (`id: null` em todos os itens) mantêm **503** quando o agente está offline. Implementação: `AgentDisconnectedBeforeDispatchError`, `agent_offline_bridge_response.ts`, `rpc_bridge_dispatch_command.ts`, `agents.controller.ts`, `agents_command.handler.ts`. Documentação: `docs/api_rest_bridge.md`, OpenAPI em `agents.routes.ts`. Testes: `agent_offline_bridge_response.test.ts`, `agents_http.integration.test.ts`, `agents_command.handler.test.ts`.
- **Arranque — hints Colmeia / socket**: `logSocketConsumerBootstrapHints()` (invocado após `createSocketServer`) emite `INFO` `socket_consumer_roles_ensured_client` quando o parse de `SOCKET_CONSUMER_ROLES` teve de acrescentar `client` (lista só `user,admin`); emite `WARN` se `SOCKET_CLIENT_AGENT_PROFILE_PUSH_ENABLED` for `false`.
- **Pub/sub `client:custom.*` / `socket:event.publish`**: chave do limitador Socket (memoria e Redis com scope `client_socket_event_publish`) passa a `client:<JWT sub do Client>`; env opcionais `SOCKET_CUSTOM_EVENT_PUBLISH_RATE_LIMIT_WINDOW_MS` e `SOCKET_CUSTOM_EVENT_PUBLISH_RATE_LIMIT_MAX` permitem tetos só Socket (por defeito espelham `REST_SOCKET_EVENT_RATE_LIMIT_*`); rejeicao pre-Zod de envelopes JSON brutos acima de `socketEventPublishRawJsonMaxBytes` (derivado dos limites REST); `requestId` do publish Socket (e `response.locals.requestId` no REST, quando existir) propagam-se ao `PayloadFrame.requestId` e a `logger.debug` `client_socket_custom_event_published`; histograma Prometheus `plug_socket_custom_event_publish_recipients_hist_*` para dimensionar fan-out. Codigo: `env.ts`, `client_socket_event_publish_socket_rate_limiter.ts`, `custom_socket_event_publish.handler.ts`, `client_socket_event_publish.service.ts`, `consumer_socket_event_sink.ts`, `socket.ts`, `custom_socket_event.ts`, `socket_consumer.metrics.ts`, `metrics.controller.ts`, `client_socket_events.controller.ts`. Testes: `client_socket_event_publish.service.test.ts`, `custom_socket_event.test.ts`, `client_socket_event_publish_socket_rate_limiter.test.ts`, `client_socket_event_publish_inflight.integration.test.ts`. Docs: `docs/configuration.md`, `docs/socket_relay_protocol.md`, `docs/socket_client_sdk.md`, `docs/scaling_and_roadmap.md`, `.env.example`.
- **Pub/sub `client:custom.*` — follow-up (investigacao)**: alinhar chave HTTP do rate limit REST a `client:<JWT sub>` (`plug_rl:client_socket_event_publish:...`); refund da quota Socket apos `executeClientSocketEventPublish` falhar (nao refund em `409` idempotencia; refund em `5xx` e erros inesperados); `plug_socket_custom_event_publish_via_socket_total` so em emissao nova (exclui `idempotentReplay`); remover `releaseSocketInflightSlot` duplicado no `.catch` do handler; `WARN` no arranque se envelope max > `SOCKET_IO_MAX_HTTP_BUFFER_BYTES`; documentacao idempotencia cross-channel, Redis e metricas (`docs/socket_relay_protocol.md`, `docs/configuration.md`, `docs/scaling_and_roadmap.md`, `docs/api_rest_bridge.md`, `docs/observability.md`).
- **Consumer `/consumers` — salas client-agent e resiliencia**: apos aprovacao de acesso (token ou dono), o hub faz `join` na room `consumer:client-agent:{clientId}:{agentId}` em sockets ja ligados na room `client:{clientId}` (sem exigir reconnect); `refundSocketRateLimitRedis` tenta uma segunda vez apos falha transitória; `socket:event.publish` so emite `socket:event.published` se o socket ainda estiver ligado; env opcional `SOCKET_CUSTOM_EVENT_PUBLISH_MAX_INFLIGHT_PER_SOCKET` para teto de inflight dedicado ao publish (quando `0`, partilha `SOCKET_CONSUMER_MAX_INFLIGHT_PER_SOCKET`). Codigo: `consumer_socket_control_sink.ts`, `client_agent_access.service.ts`, `socket.ts`, `socket_rate_limit_redis.ts`, `per_socket_inflight_gate.ts`, `custom_socket_event_publish.handler.ts`, `env.ts`. Testes e docs actualizados.

### Fixed

- **Snapshot de cliente bloqueado**: `ClientAuthService.setManagedClientStatus` chama `invalidateSnapshotCache` ao passar para `blocked`, para guards Socket/REST nao servirem estado ativo obsoleto quando `PRINCIPAL_SNAPSHOT_CACHE_TTL_MS` > 0.
- **Testes Socket + cache in-process**: `socket.integration.test.ts` invalida caches alinhado aos servicos (`removeAccess` → `AgentAccessService.invalidateAccessCache`; bloqueio de user/client → `invalidateSnapshotCache` nos helpers), evitando falsos positivos com TTL > 0.
- **ESLint no CI**: `tests/unit/application/services/agent_access.service.test.ts` — `buildService` com tipo de retorno `Promise<...>` explicito (`@typescript-eslint/explicit-function-return-type`).

### Added

- **`socket:event.publish` / `socket:event.published`**: `Client` no namespace `/consumers` pode publicar eventos `client:custom.*` com o mesmo núcleo que `POST /api/v1/client/me/socket-events` (`executeClientSocketEventPublish`, idempotência, `PayloadFrame` para subscritores). Rate limit Socket usa as env `REST_SOCKET_EVENT_RATE_LIMIT_*` com balde separado do Express; Redis opcional com scope `client_socket_event_publish`. Código: `custom_socket_event_publish.handler.ts`, `client_socket_event_publish_socket_rate_limiter.ts`, `client_socket_event_publish.service.ts`, `client_socket_event_idempotency_store.ts` (movido para `application/services`), `socket.ts`, `socket_events.ts`, `custom_socket_event.ts`, métricas `plug_socket_custom_event_publish_via_socket_total` e `plug_socket_client_event_publish_rate_limit_*`. Testes: `client_socket_events.integration.test.ts`, `custom_socket_event.test.ts`. Documentação: `docs/socket_relay_protocol.md`, `docs/socket_client_sdk.md`, `docs/configuration.md`, `docs/scaling_and_roadmap.md`, OpenAPI em `client_socket_events.routes.ts` / `swagger.ts`.

- **Sessão exclusiva por agente (`/agents`)**: env `SOCKET_AGENT_SESSION_POLICY` (default `reject_active`), `SOCKET_AGENT_REGISTER_RATE_LIMIT_*`, novo `reason` `session_active` (`-32014`) em `agent:register_error`, evento `agent:session.superseded` antes do disconnect quando `takeover_disconnect_previous`, métricas Prometheus `plug_agent_session_*`. Código: `agent_registry.registerAgentSession`, `socket.ts`, `agent_register_rate_limit.ts`, `socket_agent.metrics.ts`. Testes: `agent_registry.test.ts`, `agent_register_error.test.ts`, `agent_session_policy.integration.test.ts`.
- **Handoff socket Colmeia — itens do checklist `socket_enable_handoff_checklist.md`**:
  - **`SOCKET_CLIENT_AGENT_PROFILE_PUSH_ENABLED`** (default `true`): nova env declarada em `src/shared/config/env.ts` que gateia o registro do handler em `src/socket.ts` para o broadcast `client:agent.profile.updated`. Default preserva o comportamento always-on; setar `false` desliga só o push (kill-switch operacional) sem afetar o restante do namespace `/consumers`. Cobertura em `tests/unit/shared/config/socket_client_agent_profile_push.test.ts`.
  - **`X-Hub-Instance-Id` global**: novo middleware `src/presentation/http/middlewares/hub_instance_id.middleware.ts` montado em `src/app.ts` logo após `requestIdMiddleware`. Quando `HUB_INSTANCE_ID` está definido, o header acompanha **toda** resposta Express (REST, Swagger, `/metrics`, 404), permitindo aos clientes validar afinidade de sessão (sticky) em qualquer endpoint — antes só `GET /client/me/agents` e `GET /client/me/agents/{agentId}` o emitiam. Helper inline `maybeSetHubInstanceIdHeader` removido de `src/presentation/http/controllers/client_agents.controller.ts`. Comentário do schema (`env.ts`) e descrição OpenAPI (`swagger.ts`) atualizados. Cobertura em `tests/unit/presentation/http/middlewares/hub_instance_id.middleware.test.ts`.
  - **Documentação nginx — sticky session**: `docs/nginx_production.md` ganha secção `12) Sticky session para Socket.IO (multi-replica)` com receitas `ip_hash` (built-in) e `sticky cookie` (módulo / nginx Plus), além de protocolo de validação via `X-Hub-Instance-Id` em chamadas REST consecutivas. `deploy/nginx/plug_server.conf.example` recebe bloco `02-plug-upstream.conf` documentando ambas as opções.

- **Alinhamento Socket com plug_agente v2.8** (`docs/communication/socket_communication_standard.md` em `plug_agente`):
  - **Evento `agent:register_error`** (`socket_events.ts` + `presentation/socket/hub/agent_register_error.ts`): emitido como **JSON puro** (NÃO `PayloadFrame`) com `{ code, reason, message }` em todas as falhas de `agent:register` (payload inválido, ownership conflict, token mismatch, sem userId). `reason` segue o catálogo `invalid_request` / `invalid_payload` / `authentication_failed` / `unauthorized` / `rate_limited` / `transient_failure` / `internal_error`, permitindo ao agente decidir entre **reagendar registo** (`transient_failure`, `rate_limited`) ou **forçar reconnect** (demais).
  - **Schema zod `agentRegisterPayloadSchema`** (`shared/validators/agent_register.ts`) alinhado a `agent.register.schema.json`: valida `agentId` (trim, não vazio), `timestamp` (ISO-8601 quando enviado, opcional para back-compat), `capabilities` (`protocols`/`encodings`/`compressions` mínimo 1 item; `extensions`/`limits` defaultam a `{}`), `profile` opcional. `socket.ts` substitui validação manual por este schema.
  - **`Retry-After` HTTP** (`presentation/http/serializers/agent_rpc_retry_after.ts`): `POST /api/v1/agents/commands` agora propaga `error.data.retry_after_ms` / `error.data.reset_at` de respostas JSON-RPC `code: -32013` (notavelmente `client_token.getPolicy` rate limit em v2.8) para o header HTTP padrão `Retry-After` (em segundos, arredondado para cima). Em batches usa o **maior** valor.
  - **Hints de stream pull**: `agent:capabilities` agora inclui `extensions.recommendedStreamPullWindowSize` e `extensions.maxStreamPullWindowSize` (derivados de `SOCKET_REST_STREAM_PULL_WINDOW_SIZE`) via `buildHubServerCapabilities()`, ajudando agentes a calibrar `rpc:stream.pull` sem heurística própria.
  - **Enforcement de `signature.key_id`** (`shared/utils/payload_frame.ts`): quando `PAYLOAD_SIGNING_KEY_ID` está configurado, frames assinados sem `key_id` ou com `key_id` divergente são rejeitados com `Authentication failed` (alinhado a `payload-frame.schema.json` que marca `key_id` como required). Deployments single-key (sem `PAYLOAD_SIGNING_KEY_ID`) continuam aceitando frames sem `key_id`.
  - **`plugProfile`** atualizado de `plug-jsonrpc-profile/2.6` para `plug-jsonrpc-profile/2.8` em `HUB_TRANSPORT_EXTENSIONS`, refletindo suporte a `client_token.getPolicy` introspection.
  - **Documentação inline**: `meta.outbound_compression` em `agent_command.ts` agora documenta explicitamente que é **no-op no runtime atual** (per `socket_communication_standard.md` "Nota operacional"); `HUB_MAX_ROWS = 1_000_000` ganhou comentário sobre divergência intencional vs default 50.000 do agente (negociação `TransportLimits.negotiateWith` resolve no mínimo entre os dois).
  - **Cobertura de testes**: novos arquivos `tests/unit/shared/validators/agent_register.test.ts`, `tests/unit/presentation/socket/hub/agent_register_error.test.ts`, `tests/unit/presentation/http/serializers/agent_rpc_retry_after.test.ts`, `tests/unit/shared/constants/agent_transport_contract.test.ts`, `tests/unit/shared/utils/payload_frame.signature_key_id.test.ts` (38 testes); teste de integração `socket.integration.test.ts` "ownership changes after agent-login" passa a verificar `agent:register_error` (code `-32002`, reason `unauthorized`) em vez do antigo `app:error`. Helper e2e `tests/e2e/helpers/plug_agente_socket.ts` agora declara `limits: {}` no default de capabilities, espelhando o schema do agente.
- **Client — consulta de agentes (`isHubConnected`)**: `GET /api/v1/client/me/agents` e `GET /api/v1/client/me/agents/{agentId}` incluem `isHubConnected` (boolean) em cada `ClientAccessibleAgent`, derivado do `agentRegistry` via `isAgentConnectedToHub` em `agent_hub_connection.ts` (reutilizado no `container` para `isAgentOnline` do live profile). Header opcional `X-Hub-Instance-Id` quando `HUB_INSTANCE_ID` está definido; métricas `plug_client_me_agents_*` em `GET /metrics`. OpenAPI (`swagger.ts`); `docs/client_agent_business_rules.md` (secção 3.4), `docs/configuration.md`, `docs/observability.md`.
- **Manutencao de dados Agent**: scheduler para podar `agent_profile_revisions` e `agent_profile_write_idempotencies` por `created_at`, com envs `AGENT_PROFILE_*`, metricas `plug_agent_profile_maintenance_*` e indices de suporte em `created_at`; sweep periodico para expirar pedidos `Client -> Agent` cujo token de aprovacao venceu, remover `client_agent_access_approval_tokens` expirados e expor metricas `plug_client_agent_access_*`.
- **Documentacao (perfil de agente / versoes)**: narrativa alinhada ao hub em `docs/client_agent_business_rules.md` (`profile_version` no `agent.getProfile`, pull sync e divergencia com mesma versao, `PATCH` self-service com CAS/idempotencia, push `client:agent.profile.updated` para `Client` em `/consumers`); referencias cruzadas em `docs/configuration.md`, `docs/PROJECT_OVERVIEW.md`, `docs/observability.md` (exemplos PromQL `plug_agent_profile_*`), `docs/socket_client_sdk.md`, `docs/README.md` (OpenAPI `/docs`) e `docs/communication_sync_plug_agente.md` (campo opcional no schema publico do plug_agente).
- **Governanca `User` -> `Client`**: novos endpoints autenticados `GET /api/v1/me/clients`, `GET /api/v1/me/clients/{clientId}`, `PATCH /api/v1/me/clients/{clientId}/status`, `GET /api/v1/me/client-access-requests`, `POST /api/v1/me/client-access-requests/{requestId}/approve`, `POST /api/v1/me/client-access-requests/{requestId}/reject`, `GET /api/v1/me/agents/{agentId}/clients` e `DELETE /api/v1/me/agents/{agentId}/clients/{clientId}` para inbox de aprovacao, listagem e revogacao por owner.
- **Cobertura de integracao**: novo arquivo `tests/integration/user_clients.integration.test.ts` cobrindo cadastro de `Client` sob owner autenticado, aprovacao por inbox do owner e revogacao de acesso por agente.
- **Client -> Agent access flow**: `POST /api/v1/client/me/agents` para solicitar acesso por `agentId` com aprovacao do `User` owner; `GET /api/v1/client/me/agents`, `GET /api/v1/client/me/agents/{agentId}` e `GET /api/v1/client/me/agent-access-requests` para consultar agentes aprovados e pedidos com dados gerais/perfil, `status`, `search`, `page` e `pageSize`; `DELETE /api/v1/client/me/agents` para remover acessos da propria lista. Fluxo de decisao por email exposto em `GET /api/v1/client-access/review`, `GET /api/v1/client-access/status`, `POST /api/v1/client-access/approve` e `POST /api/v1/client-access/reject`. Testes: `tests/integration/client_agents.integration.test.ts`.
- **`PATCH /api/v1/auth/me`**: corpo `{ "celular": "<E.164>" | null }` para definir ou remover o telemóvel (mesma validação que no registo; unicidade). `UpdateMyCelularUseCase` + testes em `tests/integration/auth_profile.integration.test.ts`.
- **Admin**: log estruturado `admin_user_status_set` (`actorUserId`, `targetUserId`, `status`, `requestId`); rate limit por admin em `PATCH /api/v1/admin/users/:id/status` (`REST_ADMIN_USER_STATUS_RATE_LIMIT_*`, métrica `plug_rest_http_rate_limit_admin_user_status_rejected_total`).
- **Integração Socket**: teste `tests/integration/auth_socket_blocked.integration.test.ts` (consumidor bloqueado não conecta a `/consumers`).

- **Contas de utilizador (`UserStatus`)**: valor `blocked`; middleware `requireActiveAccount` + `requireAuthAndActiveAccount` (verificacao na BD apos JWT) nas rotas protegidas; `PATCH /api/v1/admin/users/:id/status` (admin) para `{ "status": "blocked" | "active" }` — ao bloquear, revogam-se todos os refresh tokens do utilizador. Métricas Prometheus em `GET /metrics`: `plug_auth_login_blocked_total`, `plug_auth_refresh_blocked_total`, `plug_admin_user_status_set_total`. Documentacao: `docs/user_status.md`; OpenAPI atualizado para `/auth/me` (403 quando bloqueado). Testes: `tests/unit/domain/use_cases/admin_set_user_status.use_case.test.ts`, `tests/integration/admin_users.integration.test.ts`.

- **Documentacao de desempenho**: `docs/performance_hub_agent.md` — secções _Presets recomendados_ (`.env`) e _Checklist operacional_; fragmento espelhado em `.env.example`. `docs/configuration.md` e `docs/scaling_and_roadmap.md` apontam para estes presets.
- **Métricas Prometheus** (`GET /metrics`): `plug_socket_relay_outbound_queue_jobs_finished_total`, `jobs_failed_total`, `job_duration_sum_ms`, `job_duration_avg_ms`, `job_duration_max_ms`, `inflight_request_ids`; `docs/observability.md` com exemplos PromQL. Testes em `tests/unit/presentation/socket/hub/relay_outbound_queue.test.ts`.
- **Playbook de performance (baseline e rollout)**: `docs/performance_hub_agent.md` ganhou secções de baseline obrigatório antes/depois, estratégia de auditoria por perfil e rollout agressivo faseado com critérios de promoção/rollback.
- **Snapshot mínimo de tuning**: `docs/observability.md` passa a listar o conjunto mínimo de métricas para comparação antes/depois em mudanças de bridge/relay.
- **Estudo técnico de fast-path relay**: novo documento `docs/relay_fastpath_study.md` com gate de benchmark, requisitos de segurança e critérios de rollback.

### Changed

- **Client — `ClientAccessibleAgent`**: o mapeamento `toClientAgentDto` foi extraído para `src/presentation/http/mappers/client_agent.mapper.ts`, com testes unitários em `tests/unit/presentation/http/mappers/client_agent.mapper.test.ts`; `isHubConnected` continua a ser calculado no controller via `container.isAgentConnectedToHub`. `docs/client_agent_business_rules.md` (secção 3.4) passa a orientar integradores sobre **mesma base URL** / **sticky sessions** em cenários com load balancer e várias réplicas (remissão a `docs/scaling_and_roadmap.md`).
- **Bridge RPC / documentacao**: `docs/api_rest_bridge.md` (OpenAPI: exemplos incluem `agent.getProfile` e `client_token.getPolicy`), `docs/socket_client_sdk.md` (remissao ao catalogo de metodos em `api_rest_bridge.md`), `docs/communication_sync_plug_agente.md` (checklist: novo metodo RPC exige Zod + Swagger + docs em conjunto), `docs/client_agent_business_rules.md` (remissao a `client_token.getPolicy`). Constante `AGENT_CLIENT_TOKEN_CARRIER_PARAMS_JSON_MAX_BYTES` para o teto UTF-8 de params partilhados por `agent.getProfile` / `client_token.getPolicy`; `AGENT_GET_PROFILE_PARAMS_JSON_MAX_BYTES` mantido como alias. Testes: `client_token.getPolicy` acima do teto UTF-8; batch JSON-RPC misto `client_token.getPolicy` + `sql.execute`.
- **Documentacao do fluxo de perfil do agente**: `docs/client_agent_business_rules.md`, `docs/configuration.md`, `docs/observability.md` e `docs/communication_sync_plug_agente.md` passam a documentar tambem o caminho socket `agent:profile.update` / `agent:profile.updated` e a politica de manutencao dos dados satelite do agente.
- **OpenAPI** (`GET /docs.json`): `PATCH /api/v1/agents/{agentId}/profile` inclui `409` (CAS / idempotencia) e parametro de header `Idempotency-Key`; descricao de `components.responses.Conflict` e de `ClientAccessibleAgent.profileVersion` alinhadas ao comportamento do hub.
- **Cadastro de `Client`**: `POST /api/v1/client-auth/register` nao aceita `userId` no body; o owner passa a ser resolvido por `ownerEmail` com aprovacao explicita do `User` responsavel.
- **Cadastro de `Client` com aprovacao do owner**: `POST /api/v1/client-auth/register` passa a ser publico e exige `ownerEmail`; o `Client` nasce em `pending` e so ativa apos aprovacao por token em `GET /api/v1/client-auth/registration/review`, `GET /api/v1/client-auth/registration/status`, `POST /api/v1/client-auth/registration/approve` e `POST /api/v1/client-auth/registration/reject`. Login/refresh/operacao ficam bloqueados enquanto `pending`.
- **Resiliencia e seguranca no cadastro de `Client`**: o pedido pendente agora faz cleanup se o envio do email do owner falhar, pode usar o outbox de emails de registro para entrega assíncrona, nao expoe diferenca publica entre owner inexistente e owner inativo, e `PATCH /api/v1/me/clients/{clientId}/status` deixou de ativar/rejeitar contas ainda `pending` fora do fluxo oficial de aprovacao.
- **Handshake/sync de perfil de agente**: o `agent.getProfile` deixa de disparar cedo em agentes com `extensions.protocolReadyAck=true`; nesses casos o sync roda apenas após `agent:ready`. Para agentes sem ready explícito, mantém fallback após `agent:register` (grace window). Cobertura em `tests/integration/socket.integration.test.ts`.
- **Politica de autorizacao `admin`**: `admin` passa a operar qualquer agente ativo tambem em `POST /api/v1/agents/commands`, socket `agents:command` e `relay:conversation.start`, mantendo as regras de ownership para utilizadores nao-admin.
- **Revogacao em runtime**: apos perda/revogacao de `ClientAgentAccess`, novas chamadas `relay:rpc.request` em conversa ja aberta voltam a validar acesso e passam a falhar com `AGENT_ACCESS_DENIED` (`403`), sem depender de reconexao.
- **Ownership runtime**: `agentRegistry.ownerByAgentId` deixa de ser usado para decisao de ownership; `AgentIdentity` fica consolidado como fonte de verdade para autorizacao e vinculo.
- **Ownership e catalogo de agentes**: o ownership oficial do `Agent` deixa de ser gerido manualmente por HTTP e passa a nascer apenas em `agent:register`, depois de `agent-login` válido. Nesse registo o hub consulta `agent.getProfile`, cria automaticamente o agente no catalogo quando necessario, atualiza o cadastro existente quando ja houver registo e sincroniza `lastLoginUserId` apenas como atributo operacional. `agent-login` passa a aceitar agentes ainda nao catalogados, desde que o `agentId` nao pertença a outro `User`; se pertencer, responde com `409`. Swagger, validadores e testes de regressao/integracao foram alinhados.
- **Documentacao de negocio**: `docs/client_agent_business_rules.md` passa a concentrar as regras canonicas de `User`, `Agent` e `Client`; `docs/PROJECT_OVERVIEW.md`, `docs/api_rest_bridge.md`, `docs/configuration.md`, `docs/socket_client_sdk.md` e `docs/communication_sync_plug_agente.md` foram enxugados para remover duplicacao e apontar para essa fonte de verdade.
- **Auth / Socket.IO**: handshake em `/agents` e `/consumers` rejeita JWT valido quando a conta esta `blocked` (alinhado ao HTTP). `GET /api/v1/auth/me` e `getActiveAccountUser` reutilizam o utilizador do pedido (`response.locals.activeAccountUser` / argumento `preloaded`) para evitar `SELECT` duplicado. Nova metrica Prometheus: `plug_auth_socket_blocked_total`. Ver `docs/user_status.md`.
- **REST stream materialização**: `active_stream_registry.ts` — `restMaterializeState` em rotas agregadas REST; ao remover a rota (ex.: disconnect do agente antes de `rpc:complete`), limpa-se o timeout do pedido HTTP e chama-se `reject` com **503** (`Agent disconnected while SQL stream in progress`) em vez de esperar o `timeoutMs` completo. `removeActiveStreamRoute(..., { restMaterialize: "detach" })` em `rpc_bridge_dispatch_command.ts` (timeout, abort HTTP, falha de emit) só cancela o timer e evita sobrescrever a mensagem de erro. `resetActiveStreamRegistry` aborta materializações pendentes da mesma forma.
- **Relay hub → consumer**: `relay_outbound_queue.ts` — fila serial por `requestId` + `encodePayloadFrameBridge` (gzip assíncrono quando configurado) para `relay:rpc.response` / chunk / complete, acks relay, replay idempotente e timeout; `emitRelayTimeoutResponse` corre `removeRelayRequestRoute` após emit; `resetRelayOutboundQueueState` (tails + contadores) no lifecycle do bridge.
- **Documentacao**: `docs/performance_hub_agent.md` — relay outbound alinhado à fila + bridge async; lookup de rota relay no drain de `rpc:stream.pull`.
- **Guidance de canal REST vs relay/socket**: `docs/api_rest_bridge.md` e `docs/PROJECT_OVERVIEW.md` passam a incluir matriz/prática operacional para escolher canal por volume, latência e padrão de streaming.
- **Relay stream pull**: `rpc_bridge_stream_pull.ts` — uma leitura `getRelayRequestRoute` por pull ao drenar buffer (reutilizada para auditoria de chunks e complete).
- **Documentacao**: `docs/communication_sync_plug_agente.md` — secção _Implementação no plug_server (fluxos)_ com diagramas Mermaid (REST/`agents:command` e relay); tabela de ficheiros corrige onde vive `api_version` (`rpc_bridge_command_helpers.ts` / relay), em vez de `rpc_bridge.ts`.
- **REST stream materialization**: `mergeSqlStreamRpcResponse` junta linhas de chunks com loop em vez de `push(...rows)`, evitando limites de argumentos do motor JS em resultados muito grandes.
- **Bridge latency trace retention**: `pruneBridgeLatencyTracesOlderThanDays` passa a receber opcoes (`defaultRetentionDays`, `relayRetentionDays`, `batchSize`) em vez de dias como primeiro argumento; o scheduler usa apenas `env` + `batchSize`.
- **PayloadFrame inbound**: `isPayloadFrameEnvelope` alinhado ao schema `payload-frame.schema.json` do plug_agente (`schemaVersion` 1.0, `contentType` application/json, tamanhos inteiros ≥ 0, sem propriedades extra, `signature` só com chaves permitidas); export `PAYLOAD_FRAME_SCHEMA_VERSION`; `requestId` no envelope aceita `null`; testes em `tests/unit/shared/utils/payload_frame.envelope.test.ts`.
- **Desempenho (defaults `env.ts`)**: `PAYLOAD_FRAME_ASYNC_GZIP_MIN_UTF8_BYTES` **131072**; `PAYLOAD_FRAME_ASYNC_GUNZIP_MIN_COMPRESSED_BYTES` **65536**; `SOCKET_REST_STREAM_PULL_WINDOW_SIZE` **256**; `SOCKET_REST_AGENT_MAX_INFLIGHT` **32** / `SOCKET_REST_AGENT_MAX_QUEUE` **64**; relay `SOCKET_RELAY_MAX_BUFFERED_CHUNKS_PER_REQUEST` **256** / `SOCKET_RELAY_MAX_TOTAL_BUFFERED_CHUNKS` **25600**. Com `NODE_ENV=production` e variáveis **omitidas**: `SOCKET_IO_TRANSPORTS` → só `websocket`, `SOCKET_IO_HTTP_COMPRESSION` → `false`, `PAYLOAD_FRAME_GZIP_LEVEL` → **3**, `SOCKET_AUDIT_HIGH_VOLUME_SAMPLE_PERCENT` → **25**. Ver `docs/configuration.md` e `docs/performance_hub_agent.md`; `.env.example` alinhado.
- **Inbound PayloadFrame**: `decodePayloadFrameAsync` com `PAYLOAD_FRAME_ASYNC_GUNZIP_MIN_COMPRESSED_BYTES` (defeito **65536**): `gunzip` assincrono para frames `cmp: gzip` grandes em `rpc:response`, acks e relay consumer decode. **`rpc:chunk` / `rpc:complete` mantem `decodePayloadFrame` sync** para preservar ordem por socket. `decodePayloadFrame` sync em `agent:register` / heartbeat em `socket.ts`.
- **Auditoria**: `SOCKET_AUDIT_HIGH_VOLUME_SAMPLE_PERCENT` (0–100; fora de produção defeito **100**, em produção sem env **25**) — amostragem aleatoria de eventos `relay:rpc.chunk` antes de enfileirar/INSERT; metrica `plug_socket_audit_writes_sample_skipped_total`.
- **`agentRegistry`**: `SOCKET_AGENT_KNOWN_IDS_MAX` (defeito **0** = ilimitado) — quando o conjunto de IDs “conhecidos” offline excede o teto, remove-se IDs **nao ligados** ate ficar abaixo do limite.
- **Documentacao**: `docs/observability.md` (exemplos de alertas PromQL), `docs/socket_client_sdk.md` (limites e comportamento do hub), `docs/load_testing.md` (notas HTTP/Socket).
- **Desempenho hub→agente**: `encodePayloadFrameBridge` para `rpc:request` (REST + relay) com `PAYLOAD_FRAME_ASYNC_GZIP_MIN_UTF8_BYTES` (defeito **131072**): JSON elegivel para gzip acima deste tamanho usa **gzip assincrono** (`zlib` + `promisify`) em vez de `gzipSync`; `0` desliga (sync). Pedido REST com resposta: frame e codificado **antes** de registar pending/timeout (evita timeout a contar durante compressao lenta).
- **Envelope PayloadFrame**: `omitTraceId` em `rpc:request`, `rpc:stream.pull` (materializador REST + pull relay), `relay:rpc.response` (relay para consumer), `agent:capabilities`, `hub:heartbeat_ack`, timeout relay — correlacao via `requestId` / `meta.trace_id` no JSON-RPC onde aplicavel.
- **Defaults**: `SOCKET_REST_STREAM_PULL_WINDOW_SIZE` **256**; `SOCKET_AUDIT_BATCH_MAX` **48**; `SOCKET_AUDIT_BATCH_FLUSH_MS` **200**.
- **Desempenho relay PayloadFrame**: `relay:rpc.chunk` / `relay:rpc.complete` e acks relay para o consumer usam `omitTraceId` (sem `randomUUID()` por mensagem); `requestId` no envelope mantem correlacao. Com `SOCKET_IO_TRANSPORTS=websocket` apenas, Engine.IO usa `allowUpgrades: false`.
- **Desempenho Socket.IO**: `serveClient` defeito `false`; `SOCKET_IO_HTTP_COMPRESSION` configuravel (fora de produção defeito `true`; em produção sem env `false`); `SOCKET_IO_PING_INTERVAL_MS` / `SOCKET_IO_PING_TIMEOUT_MS` opcionais; documentado em `performance_hub_agent.md` e `configuration.md`.
- **PayloadFrame gzip**: `PAYLOAD_FRAME_GZIP_LEVEL` opcional (`1`–`9`) para `gzipSync` no hub (CPU vs tamanho).
- **Socket `agents:command`**: rate limit por JWT `sub` com os mesmos `REST_AGENTS_COMMANDS_RATE_LIMIT_WINDOW_MS` e `REST_AGENTS_COMMANDS_RATE_LIMIT_MAX` que o POST HTTP (contador **separado** do Express); resposta `agents:command_response` com `error.code: TOO_MANY_REQUESTS` e `statusCode: 429`. Implementacao: `agents_command_socket_rate_limiter.ts`, sweep no timer do hub, limpeza da chave anonima no disconnect; metricas `plug_socket_agents_command_rate_limit_*` em `/metrics`.
- **Documentacao**: `socket_client_sdk.md` — paridade REST/Socket, rate limit, exemplo JSON `agents:command` (batch/paginacao), notas de **producao** para decode `PayloadFrame` (tamanhos, inflacao, assinatura) + link ao snippet; `api_rest_bridge.md` — nota cruzada no rate limit do POST commands; `README.md` — links para `socket_client_sdk` e `socket_relay_protocol`; `observability.md` — PromQL para `agents:command` rate limit.
- **PayloadFrame (hub)**: teto para tentativa de gzip configuravel por `PAYLOAD_FRAME_MAX_GZIP_INPUT_BYTES` (defeito `524288`); `preencodePayloadFrameJson` aceita `maxGzipInputBytes` opcional (testes). Documentado em `docs/configuration.md`, `api_rest_bridge.md`, `socket_relay_protocol.md`, `performance_hub_agent.md`.
- **REST `POST /agents/commands` rate limit**: o limite configuravel por `REST_AGENTS_COMMANDS_RATE_LIMIT_MAX` passa a contar por **utilizador** (JWT `sub`), nao por IP. Opcional: segundo limitador por IP (`REST_AGENTS_COMMANDS_RATE_LIMIT_IP_MAX`, `0` = desligado). Ver `docs/api_rest_bridge.md`.
- **Validacao JSON logica**: tetos UTF-8 em `sql` (1 MiB), `params` nomeado serializado (2 MiB) e `rpc.discover` `params` (64 KiB) em `agent_command.ts` + OpenAPI; ver `docs/api_rest_bridge.md`.
- **Desempenho Socket.IO**: `maxHttpBufferSize` alinhado a 10 MiB (PayloadFrame); `perMessageDeflate` desligado por defeito (`SOCKET_IO_PER_MESSAGE_DEFLATE`); `SOCKET_IO_TRANSPORTS` configurável (fora de produção defeito `websocket,polling`; em produção sem env só `websocket`). Ver `docs/performance_hub_agent.md`.
- **Defaults de throughput**: `SOCKET_REST_STREAM_PULL_WINDOW_SIZE` **256**, `SOCKET_REST_AGENT_MAX_INFLIGHT` **32**, `SOCKET_REST_AGENT_MAX_QUEUE` **64**, `SOCKET_RELAY_RATE_LIMIT_MAX_REQUESTS` **64**, buffers relay **256** / **25600** chunks.
- **Hub Socket**: `conversationRegistry.removeExpired` e `pruneExpiredRelayIdempotencyEntries` passam a recolher ids expirados antes de remover (evita apagar durante iteracao sobre `Map`). Resposta **503** com `retry_after_ms` partilhada em `serviceUnavailableWithRetry` (`shared/errors/http_errors.ts`); `rest_agent_dispatch_queue` e `rpc_bridge_dispatch_command` deixam de duplicar o helper. Documentacao do relay: secao **Rate limit por consumer (janela fixa)** em `socket_relay_protocol.md`. `agent_registry.knownAgentIds` documentado (retido pos-disconnect; sem prune).
- **Defaults de desempenho (env)**: tetos de REST/relay/auditoria evoluiram ao longo do tempo; estado atual em `.env.example` e `docs/performance_hub_agent.md`. `SOCKET_AUDIT_BATCH_MAX` **48**, `SOCKET_AUDIT_BATCH_FLUSH_MS` **200**; `SOCKET_RELAY_IDEMPOTENCY_CLEANUP_INTERVAL_MS` **120000**. Envelopes de alta frequencia usam `omitTraceId` onde documentado; `meta.trace_id` no comando JSON-RPC continua quando o bridge injeta.
- **REST bridge (`sql.execute` unico)**: materializacao de stream com **creditos por janela** (como o relay): um pull inicial e novos `rpc:stream.pull` apenas quando a janela se esgota, em vez de um pull por chunk. Metrica `plug_rest_sql_stream_materialize_pulls_total`.
- **Timeout do bridge**: espera HTTP/Socket alinhada a `options.timeout_ms` de `sql.execute` / `sql.executeBatch` (`computeBridgeWaitTimeoutMs`); `body.timeoutMs` aceita ate **360000** ms (Zod + OpenAPI).
- **`api_version`**: repasse ao agente **preserva** o valor enviado pelo cliente; se ausente, usa `"2.5"` (REST batch item, comando unico e relay).
- **PayloadFrame (saida)**: opcao `PAYLOAD_SIGN_OUTBOUND=true` assina frames gerados pelo hub quando `PAYLOAD_SIGNING_KEY` esta configurada (`finishPayloadFrameEnvelope` / `encodePayloadFrame`).
- **OpenAPI**: schemas `SqlExecuteOptions`, `SqlExecuteBatchOptions` e `AgentCommandPagination` passam a declarar os mesmos `maximum` que o validador Zod (`AGENT_TIMEOUT_MS_LIMIT`, `AGENT_MAX_ROWS_LIMIT`, `AGENT_PAGE_SIZE_LIMIT`).
- **Documentacao**: `api_rest_bridge.md` (secao OpenAPI/Swagger); exemplos adicionais em `POST /agents/commands` (`pagination`, `execution_mode` preserve, `sql.cancel`, `rpc.discover`); `socket_relay_protocol.md` (teto 512 KiB para tentativa de gzip outbound); `communication_sync_plug_agente.md` (verificacao vs standard/guia plug_agente e nota sobre o exemplo Node do guia binario).
- **Handshake `agent:capabilities`**: `extensions.signatureAlgorithms` anuncia `["hmac-sha256"]`, alinhado ao exemplo do `socket_communication_standard.md` do plug_agente (assinatura de frame continua opcional).
- **Métricas REST bridge**: percentis p95/p99 de latencia usam **quickselect** compartilhado (`shared/utils/percentile.ts`).
- **Relay / `rpc_bridge`**: amostras de latencia por agente em **buffer circular** (`shared/utils/latency_ring_buffer.ts`); cleanup de streams/relay indexado por consumer/agent (**O(k)** no disconnect); `rpc:batch_ack` com varios IDs reutiliza **um** `JSON.stringify`+gzip por payload; logs de ack/stream em **DEBUG**.
- **Auditoria Socket**: opcao de **lote** (`SOCKET_AUDIT_BATCH_MAX` / `SOCKET_AUDIT_BATCH_FLUSH_MS`), flush no shutdown, gauge `plug_socket_audit_queued_events`.
- **Bridge REST e Socket (`agents:command`)**: `id` JSON-RPC **omitido** passa a receber **UUID gerado pelo servidor** antes do envio ao agente; a API **aguarda** `rpc:response` (HTTP `200` / resposta completa no Socket). Antes, `id` omitido era tratado como notification (HTTP `202` sem corpo de resultado).

### Removed

- **Ownership manual de `User` -> `Agent`**: removidas as rotas HTTP de mutacao `POST/DELETE /api/v1/me/agents` e `POST/DELETE/PUT /api/v1/users/:userId/agents`. `GET /api/v1/me/agents` e `GET /api/v1/users/:userId/agents` continuam apenas como leitura.
- **Mutacao HTTP do catalogo de agentes**: removidas `POST /api/v1/agents/catalog` e `PATCH /api/v1/agents/catalog/{agentId}`. O catalogo passa a ser mantido automaticamente pelo fluxo do agente; por HTTP, permanece apenas leitura e a desativacao administrativa.

### Migration

- **Operacao**: se precisares do comportamento anterior (auditoria 1 INSERT por evento, menos paralelismo REST, janela de pull menor, gzip sempre sincrono no bridge, buffer Engine.IO 1 MB, deflate WS ativo), define explicitamente `SOCKET_AUDIT_BATCH_MAX=1`, `SOCKET_AUDIT_BATCH_FLUSH_MS=150`, `SOCKET_REST_AGENT_MAX_INFLIGHT=8`, `SOCKET_REST_AGENT_MAX_QUEUE=16`, `SOCKET_REST_STREAM_PULL_WINDOW_SIZE=32`, `PAYLOAD_FRAME_ASYNC_GZIP_MIN_UTF8_BYTES=0`, `SOCKET_IO_MAX_HTTP_BUFFER_BYTES=1000000`, `SOCKET_IO_PER_MESSAGE_DEFLATE=true`, `SOCKET_RELAY_IDEMPOTENCY_CLEANUP_INTERVAL_MS=60000`, etc.
- Clientes que dependiam de **HTTP 202** ao **omitir** `id` devem:
  - passar a omitir `id` e consumir **HTTP 200** com `response` normalizada, **ou**
  - enviar explicitamente **`"id": null`** se o comportamento desejado continuar sendo fire-and-forget (notification).
- Clientes Socket em `agents:command` com a mesma expectativa de “notification sem `id`” devem usar **`id: null`** ou adaptar para a resposta com resultado.

### Added (Bridge e observabilidade)

- **Bridge latency traces**: vista SQL `bridge_latency_trace_hourly_rollups` (percentis horarios por canal/outcome/metodo); env `BRIDGE_LATENCY_TRACE_PHASES_MISMATCH_WARN_MS`, `BRIDGE_LATENCY_TRACE_REDACT_USER_ID`, `BRIDGE_LATENCY_TRACE_TRUNCATE_REQUEST_ID_CHARS`, `BRIDGE_LATENCY_TRACE_RELAY_RETENTION_DAYS`; metrica `plug_bridge_latency_trace_phases_mismatch_total`; retencao distinta para `channel = relay`; exemplo Grafana `docs/grafana/bridge_latency_trace_minimal.json`.
- **Documentacao**: `docs/configuration.md`, `docs/observability.md`, `docs/scaling_and_roadmap.md`, snippet `docs/snippets/payload_frame_client_encode.ts`.
- **Testes de contrato (`npm run test:contract`)**: `plug_agente_optional.contract.test.ts` resolve o checkout do agente por `PLUG_AGENTE_ROOT`, `../plug_agente` ou caminho Windows conhecido; valida OpenRPC (versao >= 2.5), existencia dos `schemas/*.json`, compilacao Ajv (draft 2020-12) e payloads exemplo cruzados com Zod (`bridgeCommandSchema`). Dev deps: `ajv`, `ajv-formats`.
- **`meta.outbound_compression`**: campo opcional `none` \| `gzip` \| `auto` no envelope JSON-RPC — validacao em `agent_command.ts`, OpenAPI `RpcMeta`, doc REST (`api_rest_bridge.md`).
- **PayloadFrame gzip (hub → agente)**: campo opcional `payloadFrameCompression` (`default` \| `none` \| `always`) no body de `POST /api/v1/agents/commands`, em `agents:command` e no envelope JSON de `relay:rpc.request` (junto a `conversationId` e `frame`). `default` usa modo **auto** (gzip so se menor que JSON UTF-8, como plug_agente `OutboundCompressionMode.auto`); `always` forca gzip mesmo quando expande. Capabilities do hub incluem `outboundCompressionMode: "auto"`.
- **`rest_sql_stream_materialize.ts`**: estado e passo puro de creditos do stream REST materializado extraidos de `rpc_bridge.ts` (modularizacao incremental).
- **`rest_agent_dispatch_queue.ts`**: fila e limite de inflight por agente (`acquireRestAgentDispatchSlot`) extraidos de `rpc_bridge.ts`; hook `wireRestAgentDispatchQueueMetrics` para `restPendingRejected`.
- **`rest_pending_requests.ts`**: mapa de JSON-RPC `id` (correlation) -> `PendingRequest`, contagem logica e helpers (`registerRestPendingRequest`, `forEachUniqueRestPendingRequest`, etc.) extraidos de `rpc_bridge.ts`.
- **`relay_idempotency_store.ts`**: mapas de idempotencia por conversa, timer de limpeza e `pruneExpiredRelayIdempotencyEntries` extraidos de `rpc_bridge.ts`.
- **`relay_stream_flow_state.ts`**: estado mutavel de backpressure do stream relay (creditos, chunks bufferizados, complete pendente) extraido de `rpc_bridge.ts`.
- **`relay_request_registry.ts`**: rotas relay pendentes (`RelayRequestRoute`), contagens por conversa/consumer, indices por socket e `registerRelayRequestRoute` / `removeRelayRequestRoute` extraidos de `rpc_bridge.ts`.
- **`bridge_relay_health_metrics.ts`**: circuit breaker por agente, amostras de latencia, contadores `relayMetrics`, falhas de decode de frame, `buildRelayHubMetricsSnapshot`, logger periodico (`scheduleRelayHubMetricsLogger`) e `resetRelayHubHealthAndMetrics` extraidos de `rpc_bridge.ts`.
- **`active_stream_registry.ts`**: rotas de stream ativas (REST + relay), indices por consumer/agent/conversa, `upsertActiveStreamRoute` / `removeActiveStreamRoute` / `resolveActiveStreamRoute` e integracao com `restSqlStreamMaterializeClearRequest` extraidos de `rpc_bridge.ts`.
- **`rpc_bridge_command_helpers.ts`**: helpers puros JSON-RPC / `BridgeCommand` (`pickResponseIds`, `toCorrelationIds`, `withBridgeMeta`, `resolveOutboundApiVersion`, `extractStreamIdFromRpcResponse`, `isBatchCommand`) extraidos de `rpc_bridge.ts`.
- **`rpc_bridge_relay_stream.ts`**: `createRelayStreamHandlers` e `emitRelayTimeoutResponse` (stream relay agente→consumer, backpressure, timeout + idempotencia) extraidos de `rpc_bridge.ts`; emissao ao consumer injetada via `EmitToConsumerFn`.
- **`rpc_bridge_agent_inbound.ts`**: eventos **do agente** (`rpc:response`, chunk, complete, ack, batch_ack) — REST pendente + relay + materializacao SQL stream — via `createRpcBridgeAgentInboundHandlers` (deps: `emitToConsumer`, `emitRpcStreamPullForRoute`); `rpc_bridge.ts` reexporta os mesmos nomes publicos.
- **`rpc_bridge_stream_pull.ts`**: `createRequestAgentStreamPull` — `agents:stream.pull` / creditos relay apos `rpc:stream.pull` ao agente (deps: `getAgentsNamespace`, `emitToConsumer`).
- **`rpc_bridge_dispatch_relay.ts`**: `createRpcBridgeRelayDispatch` — `dispatchRelayRpcToAgent`, `requestRelayStreamPull` (validacao frame, limites relay, idempotencia, timeout, emissao `rpc:request`).
- **`rpc_bridge_dispatch_command.ts`**: `createDispatchRpcCommandToAgent` — REST + Socket `agents:command` (pending requests, notificacao sem `id`, `sql.execute` stream aggregate); exporta `DispatchRpcCommandInput` / `DispatchRpcCommandResult`.
- **`rpc_bridge_lifecycle.ts`**: `cleanupConsumerStreamSubscriptions`, `cleanupAgentStreamSubscriptions`, `cleanupPendingRequestsForAgentSocket`, `cleanupConversationStreamSubscriptions`, `resetRpcBridgeMutableStores` (stores + timers); `rpc_bridge.resetSocketBridgeState` chama `resetRpcBridgeMutableStores` e anula refs aos namespaces Socket.IO.
- **`PAYLOAD_SIGN_OUTBOUND`**, **`SOCKET_REST_STREAM_PULL_WINDOW_SIZE`** (`env` + `.env.example`).
- **`merge_sql_stream_rpc_response.ts`**, **`extractSqlStatementTimeoutMs` / `computeBridgeWaitTimeoutMs`** em `command_transformers.ts`.
- Variavel de ambiente **`BRIDGE_LOG_JSONRPC_AUTO_ID`**: quando `true`, log **INFO** estruturado ao auto-atribuir `id`.
- Em **`NODE_ENV=development`**, o mesmo evento e emitido em nivel **DEBUG** (sem variavel).

### Historical roadmap notes

- **Modularizar `rpc_bridge.ts`**: _feito_ — modulos acima + `rpc_bridge_stream_pull.ts`, `rpc_bridge_dispatch_relay.ts`, `rpc_bridge_dispatch_command.ts`, `rpc_bridge_lifecycle.ts`; `rpc_bridge.ts` concentra namespaces Socket.IO, `emitToConsumer`, metricas e composicao das factories.

## [1.0.0] - 2026-01-16

Status: baseline
Build: 1.0.0
Source: 60d2fbc646c1baf56de458c4b2a97f1eaf2f9130

- Initial backend baseline, recorded as plug_backend in the first Git commit.

This is a reconstructed source baseline, not evidence of publication. No semantic
release tags exist. Later changes remain Unreleased because Git does not establish
a release boundary. REST/RPC contract versions are independent of this package.
