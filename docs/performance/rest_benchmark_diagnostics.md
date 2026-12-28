# Diagnóstico do benchmark REST

O [executor v18](../../scripts/run-rest-bench-comparison.mjs) compara dois processos por par, na mesma CPU. Execute as duas revisões com os mesmos arquivos `tests/performance/rest_api_bench*.ts` e `tests/config/vitest.rest-perf.config.mjs`. Os relatórios v17 não contêm todas as medições necessárias. Preserve-os como histórico e gere novos relatórios dos dois lados.

## 1. Conferir a integridade

O [comparador](../../tests/performance/rest_api_bench_reports.ts) exige quatro rodadas por revisão e nove repetições por rodada no modo pareado. Recalcula p50, p95 e p99 por posição na série ordenada, a mediana das nove repetições e a média dos dois valores centrais das quatro rodadas. Valida a árvore nas duas revisões, incluindo nomes, amostras na ordem original, erros, timeouts, vazão e crescimento de heap. A vazão considera o tempo do bloco inteiro, inclusive o trabalho do gerador entre pedidos.

Cada repetição incorpora todas as respostas normalizadas em ordem em um SHA-256. Uma resposta intermediária divergente altera o resumo mesmo quando a última coincide. A sequência de resumos dos blocos deve coincidir entre rodadas e revisões. Em `idempotency_capacity`, as chaves avançam entre repetições. Guarde apenas os resumos. A normalização histórica de UUID, data e ETag e a [compatibilidade do detalhe REST](e2e_benchmark_hub_agent.md#comparação-do-detalhe-de-agente-entre-rest-230-e-240) continuam aplicáveis. O resumo verifica equivalência dos campos normalizados, sem autenticar a origem do arquivo.

## 2. Interpretar a decisão

Abra `tmp/rest-bench-comparison/decision.json`. Somente `passed` com processo concluído com código zero aprova a comparação. Guarde o diretório inteiro, inclusive `history/<id>/1` e, se existir, `history/<id>/2`. Cada tentativa conserva os processos, horários, configurações, fingerprints, amostras e diagnósticos. Os relatórios de referência e candidata na raiz representam a primeira tentativa. O `schedule.json` da raiz aponta a decisão final.

- O limite por cenário permanece em p95 ≤ 105% da referência, vazão ≥ 85% e crescimento de heap ≤ 110%. A exceção existente de `refresh_saturated` continua limitada ao desempenho. Erros e inconsistências continuam bloqueantes.
- A [decisão](../../tests/performance/rest_api_bench_decision.ts) compara o p95 oficial com a mediana geométrica das 36 razões pareadas, calculada pela exponencial da mediana dos logaritmos. Também verifica se pelo menos três dos quatro pares de processos caem do mesmo lado do limite que o resultado oficial. São sinais de estabilidade, sem interpretação de intervalo de confiança.
- Uma divergência nesses sinais pede uma única confirmação completa e independente no mesmo ambiente. Falha de integridade, vazão, heap ou excesso consistente de p95 encerra a comparação com falha. Uma falha isolada de processo ou da infraestrutura interrompe o executor.
- Se uma tentativa exceder o limite, uma posterior aprovação isolada não libera a comparação. Quando a primeira medição estiver dentro do limite mas instável, uma confirmação estável dentro do limite permite aprovar. Se a dúvida persistir, `inconclusive` bloqueia. Uma interrupção mantém `incomplete`. Não repita até obter verde. Preserve as duas tentativas, reduza a carga concorrente e investigue o cenário. O prazo do job continua o mesmo.

## 3. Reproduzir com controle A/A

Prepare duas cópias isoladas dos mesmos fontes, instale as dependências em ambas com `npm ci` e rode `npm run db:generate`. Configure somente serviços locais descartáveis, com PostgreSQL migrado em um banco modelo sem conexões, cujo nome termine em `_test`, e Redis exclusivo com bancos lógicos de 1 a 8. Siga as variáveis do [job REST](../../.github/workflows/ci.yml). Não use credenciais nem dados reais.

Exemplo em PowerShell após configurar `DATABASE_URL`, `AGENT_HUB_PRESENCE_REDIS_URL` e `REST_SOCKET_EVENT_IDEMPOTENCY_REDIS_URL` no ambiente de teste.

```powershell
$env:NODE_ENV = 'test'
$env:CONTAINER_PERSISTENCE_MODE = 'prisma'
$env:AGENT_HUB_PRESENCE_ENABLED = 'true'
$env:HUB_INSTANCE_ID = 'rest-bench'
$env:REST_AGENT_PROFILE_REFRESH_CONCURRENCY = '4'
$env:REST_BENCH_ISOLATED_DATABASE = 'true'
$env:REST_BENCH_ISOLATED_REDIS = 'true'
$env:REST_BENCH_GROUP = 'catalog'
node --import tsx scripts/run-rest-bench-comparison.mjs --aa --base ../copia-identica
```

O modo `--aa` exige o mesmo fingerprint dos fontes, manifestos de dependências, configuração e arquivos de benchmark medidos. A execução normal entre revisões usa `--base` sem `--aa`. A/A mede o ruído do ambiente. Para validar uma alteração, faça também a comparação entre a referência e a candidata. Uma confirmação pode dobrar o trabalho total.

Em cada tentativa, os [controles sintéticos](../../tests/performance/rest_api_bench_controls.ts) usam cópias da referência. Confira `controls.json`. As séries idênticas e +4% devem passar. As de +5,1%, +8% e +10% devem falhar em cada cenário sujeito ao limite. A execução falha se o comparador deixar escapar uma regressão simulada ou reprovar um controle válido. Essa calibração usa as latências coletadas e preserva os relatórios reais.

## 4. Investigar a cauda

Consulte `p99.json` por tentativa. Um aumento acima de 5% no p99 gera um aviso de diagnóstico independente do limite de p95. Nos arquivos de cada processo, consulte `warmups` e `scenarios[].repetitions[].observation`. Compare o p95 das primeiras e últimas 64 operações, o tempo das coletas explícitas antes e depois do bloco, as coletas observadas pelo Node com início dentro do intervalo e o atraso do event loop. Os dois recortes coincidem em blocos de 64 operações. Todas as operações medidas permanecem no cálculo oficial.

Confira também CPU, afinidade, memória, sistema, versão do V8 e carga no `schedule.json` da tentativa. No Windows a carga média do sistema pode aparecer zerada. Uma correlação entre GC, CPU e p95 por si só não demonstra causalidade. Um controle realizado em outra máquina não substitui a medição no ambiente em análise.

Para testar as regras sem banco, execute `npm test -- tests/unit/performance`.

## Evidência local da mudança de instrumento

Em 28/12/2026, a referência `0fad221` e a cópia local com o executor v18 usaram o mesmo código da aplicação, Node 26.15.1 no Windows, Prisma 7.10.1, PostgreSQL 16.15 e Redis 7.4.12 descartáveis. Cada execução independente de `npm run test:perf:rest-api` incluiu 47.232 operações em nove cenários, sem erros ou timeouts. A última registrou nove aquecimentos e 81 blocos. Os resumos das respostas da etapa 1 e do executor final coincidiram nos nove cenários.

| p95 em ms              | v17    | Etapa 1 | v18 final |
| ---------------------- | ------ | ------- | --------- |
| `catalog_small`        | 1,370  | 1,336   | 1,329     |
| `catalog_many`         | 1,523  | 1,430   | 1,342     |
| `managed_clients`      | 3,556  | 4,151   | 3,764     |
| `registry_page`        | 1,432  | 1,391   | 1,338     |
| `etag_poll`            | 1,218  | 1,226   | 1,225     |
| `remote_presence`      | 6,587  | 5,986   | 5,900     |
| `refresh_mixed`        | 16,347 | 16,381  | 16,372    |
| `refresh_saturated`    | 32,266 | 33,448  | 32,473    |
| `idempotency_capacity` | 4,803  | 4,201   | 4,320     |

Na sequência acima, `managed_clients` variou +5,85% entre v17 e v18. A contraprova isolou esse cenário com `REST_BENCH_SCENARIOS=managed_clients`, sem grupo, em oito processos novos na CPU 0 com clones do mesmo banco modelo. A ordem foi v17, v18, v18, v17, v18, v17, v17, v18. Cada processo aqueceu com 128 pedidos e mediu nove blocos de 768. Nas medianas dos quatro processos por instrumento, o p95 passou de 3,175 para 3,239 ms (+2,02%), p99 de 4,244 para 4,268 ms (+0,56%), vazão de 391,88 para 382,25 pedidos/s (−2,46%) e crescimento de heap de 22.003.708 para 22.157.912 bytes (+0,70%). Essas duas medições descrevem o custo e a variabilidade dos instrumentos. A comparação oficial exige o mesmo executor nas duas revisões.

No teste operacional `--aa` do v18, `REST_BENCH_SCENARIOS=remote_presence` executou oito processos com fingerprints iguais. O p95 variou de 5,969 para 6,087 ms (+1,97%). A decisão foi `passed` na primeira tentativa. Os controles detectaram os três aumentos acima de 5%. O caminho de confirmação e a interrupção foram exercitados em [testes controlados](../../tests/unit/performance/rest_api_bench_decision.test.ts). O resultado local não assegura a mesma dispersão em outros ambientes.
