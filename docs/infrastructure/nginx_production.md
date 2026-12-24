# Nginx em produção

O [índice da configuração](../../deploy/nginx/plug_server.conf.example) aponta
para os arquivos que compõem o proxy. Os valores são exemplos do repositório.
Confira o que está carregado na instância com `nginx -T`.

O [manifesto persona-v2](../../contracts/persona-v2-release.json) continua com
`ready: false`. Este guia descreve a configuração do proxy e não autoriza
publicação, build Docker de produção ou migrações.

## Configuração de referência

| Componente | Arquivo | O que conferir |
| --- | --- | --- |
| Upgrade do Socket.IO | [Mapa de conexão](../../deploy/nginx/conf.d/00-connection-upgrade-map.conf) | Carregar uma vez no contexto `http`. |
| Limites | [Zonas](../../deploy/nginx/conf.d/01-plug-rate-limit.conf) | Conferir as zonas antes de ativar o site. |
| Destino do proxy | [Upstream](../../deploy/nginx/conf.d/02-plug-upstream.conf) | Ajustar endereço e porta à instância. |
| Compressão | [Gzip](../../deploy/nginx/conf.d/03-plug-gzip.conf) | Verificar a resposta no Node e na borda. |
| Logs | [Redação do acesso](../../deploy/nginx/conf.d/04-plug-access-log-redaction.conf) | Evitar registro de parâmetros sensíveis. |
| Encaminhamento | [Snippet do proxy](../../deploy/nginx/snippets/plug_server_proxy.conf) | Conferir cabeçalhos e destino. |
| Rotas | [Site HTTPS](../../deploy/nginx/sites/plug-server.example.conf) | Ajustar domínio, certificados, caminhos, aliases e redirecionamento HTTP. |

## Integração com o hub

Confira `HTTP_TRUST_PROXY`, `CORS_ORIGIN`, `UPLOADS_DIR`, `UPLOADS_PUBLIC_BASE_URL`
e `CLIENT_THUMBNAIL_MAX_BYTES` no [guia de configuração](../configuration.md).
O exemplo reserva `11m` para o corpo da requisição, incluindo o multipart.

## Swagger e OpenAPI

Com `SWAGGER_ENABLED=true`, o Node serve o HTML em `/docs/`, os scripts de
inicialização e o documento em `/docs.json` e `/openapi.json`. Os dois caminhos
JSON usam o mesmo ETag. Se a documentação for restrita, aplique a mesma
política à interface e aos dois caminhos JSON.

O site de exemplo lê o CSS, o bundle e o preset do Swagger de
`/var/lib/plug_server/swagger-ui-dist/`. Para atualizar esses arquivos no host
que atende os aliases, execute `npm run sync:swagger-static` com Bash disponível.
Confirme que o usuário do Nginx consegue ler os arquivos.

## Upload de thumbnail: pontos criticos

- `client_max_body_size` no Nginx deve ser >= `CLIENT_THUMBNAIL_MAX_BYTES`. Se reduzir o exemplo para **5m**, nao aumente o backend acima disso.
- Se o Nginx servir `/uploads` via `alias`, manter permissao de leitura para o utilizador do Nginx.
- Garantir persistencia em disco (volume) para nao perder thumbnails em restart/deploy.
- Definir rotina de backup e limpeza de thumbnails antigas/orfas se o volume nao for descartavel.
- Em ambiente multi-instancia, preferir storage partilhado/objeto remoto; storage local por pod/VM pode quebrar acesso ao ficheiro apos balanceamento ou troca de instancia.

## Cabeçalhos e origens

Confira no [snippet de encaminhamento](../../deploy/nginx/snippets/plug_server_proxy.conf)
o host, o protocolo e a cadeia de proxies. Restrinja as origens da aplicação
em produção e ajuste o redirecionamento HTTPS e o HSTS à política do domínio.

## Verificação da configuração

1. Compare o site ativo com o exemplo e confira as permissões de leitura dos arquivos.
2. Valide com `nginx -t`. Em uma alteração autorizada, recarregue o serviço após a validação.
3. Compare `/api/v1/health/live` e `/api/v1/health/ready` no upstream e na borda.
4. Verifique a conexão Socket.IO, a leitura de uma thumbnail de teste e, quando habilitados, o Swagger e os dois documentos JSON.

### Swagger em branco ou com erro 503

Compare a mesma URL no Node e no endereço público. Se apenas a borda falhar,
confira os aliases, os arquivos sincronizados, a ordem das regras de localização,
os limites de requisições e o cache da CDN. Se o Node também falhar, confira
`checks.swaggerEnabled` em `/api/v1/health/ready` e os logs da aplicação.

Script operacional (no servidor, com `bash`): [`scripts/check_swagger_edge.sh`](../../scripts/check_swagger_edge.sh) — define `PORT` e `PUBLIC_URL` para comparar HTTP codes no Node vs na borda.

Para incidente intermitente (F5 as vezes carrega, as vezes 503), rode a amostragem repetida:

```bash
PORT=4000 PUBLIC_URL=https://api.seudominio.com npm run check:swagger-flaky
```

Saida esperada em ambiente estavel: apenas `200` na secao **Estabilidade em repeticao** e na secao **Simulacao de F5 (rajada de assets)**.

## Limites e timeouts

Consulte a [tabela de zonas e timeouts](../limits/limites_acesso_e_quotas.md#nginx-borda)
e as [regras de alerta](../observability/alerts/rate_limits.yml).
O exemplo reserva 24 horas de leitura e escrita para Socket.IO.
Evite aplicar `limit_req` aos arquivos do Swagger, carregados em paralelo.

## Compressão HTTP

O [Express](../../src/app.ts) usa `compression` com limiar de 1 KiB.
Compare `Content-Encoding` e o conteúdo descomprimido no upstream e na borda,
com e sem `Accept-Encoding: gzip`. O cabeçalho `X-No-Compression: 1` desativa
a compressão no Express para o pedido de diagnóstico. Confira separadamente
as regras de gzip do Nginx.

## TLS global, logs e multi-instancia

- **`nginx.conf` (http):** endurecer `ssl_protocols` para **TLSv1.2 TLSv1.3**, `ssl_prefer_server_ciphers off`, e `server_tokens off` (afeta todos os virtual hosts no mesmo servidor).
- **Logs:** em Ubuntu o pacote `nginx` costuma instalar rotacao em `/etc/logrotate.d/nginx`; confirmar espaco em disco e retencao.
- **Multi-instancia / balanceador:** se houver varios processos Node, o storage em `UPLOADS_DIR` tem de ser **partilhado** (NFS, object storage) ou o Nginx tem de servir sempre o mesmo volume; caso contrario thumbnails podem falhar apos mudanca de instancia.

## Upstream e `X-Hub-Instance-Id`

O upstream de exemplo usa um único destino em `127.0.0.1:4000`.
Em uma topologia com réplicas, verifique o roteamento, a
[presença distribuída](../adrs/0010-agent-hub-presence-redis.md) e o volume de uploads.

Defina `HUB_INSTANCE_ID` (ex.: `plug-4000`) para observabilidade. **Toda resposta
Express** pode incluir `X-Hub-Instance-Id` via `hubInstanceIdMiddleware`:

```bash
curl -sI -H "Authorization: Bearer $TOKEN" \
  https://api.seudominio.com/api/v1/client/me/agents \
  | grep -i x-hub-instance-id
```

Com um único destino, o identificador deve permanecer estável entre as consultas.

## Troca de versão sem parar o proxy

O [comando de troca](../../deploy/nginx/switch-hub.sh) atende ao modelo dedicado
`/etc/nginx/conf.d/02-plug-upstream.conf`, com um único servidor HTTP em loopback,
keepalive 64 e TLS local na porta 443 com certificado válido. Requer `flock`,
`curl` e permissão para editar esse arquivo e recarregar o Nginx. Não usar com
balanceamento personalizado, arquivo montado individualmente ou proxy compartilhado.

1. Siga as [fases do banco](../api/management_migrations.md). Em cada troca,
   mantenha a instância atual e inicie outra em porta distinta com novo
   `HUB_INSTANCE_ID`. Use identificadores distintos também após a normalização
   das chaves Redis. As duas instâncias precisam compartilhar o mesmo Redis de
   presença e namespace. Cada instância tem seu próprio canal de comandos,
   com uma única assinatura por destino. Confira o armazenamento compartilhado,
   compatibilidade de escritores, sessões e tarefas exclusivas antes de prosseguir.
   Use transporte WebSocket. Se houver sessões Socket.IO em polling, garanta
   afinidade durante toda a sessão antes de mudar o tráfego. O modelo de destino
   único não preserva afinidade entre requisições HTTP distintas após uma troca.
2. Execute, por exemplo, `sh deploy/nginx/switch-hub.sh api.exemplo.com 4000 azul 4001 verde`.
   Os argumentos são o domínio, a porta e o ID atuais, seguidos da porta e do ID novos.
   O comando confere a prontidão e a identidade, substitui o arquivo por renomeação
   atômica, valida a configuração e recarrega o Nginx. Exige três confirmações
   consecutivas da identidade esperada em novas conexões TLS locais, com 200 ms
   entre elas e até 15 tentativas. Confere também a instância diretamente.
   Em falha tenta restaurar a configuração anterior e aplica o mesmo critério
   à verificação do retorno pela borda.
   Se o retorno não puder ser confirmado, conserve os dois processos e inspecione
   `nginx -T`, o arquivo e as respostas locais antes de qualquer nova ação.
3. Verifique a borda externa, erros e latências. Aguarde o término dos workers
   antigos do Nginx, dos pedidos ativos, das conexões Socket.IO e das tarefas
   antigas antes de desativar qualquer processo ou concluir uma contração.
   WebSockets podem prolongar a drenagem. O comando não encerra conexões nem
   repete requisições. Enquanto o esquema permitir, inverta os pares de porta
   e ID para voltar à versão compatível.

### Agentes conectados durante a troca

O WebSocket permanece no processo que aceitou a conexão. O novo Hub resolve
a presença a cada comando REST remoto e aguarda a assinatura do canal de resposta
antes do envio. O Hub que mantém o agente conectado valida o transporte e
executa o encaminhamento local. Uma resposta perdida não autoriza reenvio.
Se a execução de SQL ou uma ação mutável ficar com resultado incerto,
consulte o estado da operação antes de decidir como prosseguir. Um erro
`404` da réplica também não autoriza reenviar comandos protegidos.
Se a resposta não alcançar um assinante, procure
`agent_hub_bridge_reply_publish_failed` nos logs da réplica do agente.
Conversas de relay e callbacks de streaming ao vivo continuam exigindo afinidade
na mesma instância. A troca do proxy não migra esses estados entre processos.

Monitore também os retornos de `/api/v1/agents/commands`. A prontidão HTTP e
os contadores de comandos pendentes podem estar normais com agentes ociosos na
porta anterior. Mantenha o processo e sua política de reinício enquanto houver
conexões. Não recrie seu serviço Compose para instalar a próxima versão.

No mesmo namespace de rede do Hub Linux, confira a porta anterior com
`sh deploy/nginx/check-hub-drain.sh 4000`. O comando recusa a porta ativa,
configuração desconhecida, troca concorrente ou sessões TCP ainda abertas.
Ele não encerra processos. Mesmo com saída zero, confira separadamente os
workers antigos do Nginx, jobs, outros escritores e requisições em andamento.
Se os agentes continuarem conectados, aguarde a desconexão natural. Adie
qualquer migração incompatível até a retirada efetiva dos escritores antigos.

O [ensaio da CI](../../deploy/nginx/test-switch.sh) usa Nginx real com TLS e
respostas simuladas de duas versões. Exercita POSTs durante a troca e o retorno,
compara uma transferência em andamento byte a byte e verifica quadros WebSocket
antes e depois do reload na mesma conexão. Também recusa identidade incorreta
e força uma falha de prontidão pelo proxy. O retorno
automático limita a exposição à falha, sem recuperar pedidos já recusados.
O ensaio não comprova migração de sessões Socket.IO nem disponibilidade externa.
