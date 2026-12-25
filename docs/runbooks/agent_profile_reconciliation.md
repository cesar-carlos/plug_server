# Reconciliação de versões do perfil do agente

Se a reinstalação gerou outro UUID, [recupere o agentId original](agent_installation_recovery.md) antes de reconciliar o perfil.

`agent:register` pode enviar um snapshot local ao hub. O ACK confirma o registro da
conexão, não a aplicação do perfil nem o download do catálogo do servidor.
`agent.getProfile` também consulta o agente; repetir esse RPC não atualiza seu
perfil local. Versão de perfil não é versão do executável do agente.

Quando `remoteProfileVersion < currentProfileVersion`, o hub preserva o catálogo
mais novo. Não reduza a versão do banco, remova a proteção ou incremente apenas
o contador local: isso pode transformar conteúdo antigo em uma atualização válida.

## Diagnóstico

- `agent_profile_update_skipped_stale_remote_version`: a gravação foi ignorada.
- `agent_profile_sync_requires_reconciliation`: o snapshot de registro não foi
  aplicado porque o servidor retornou versão superior. Inclui ambas as versões
  e `recoveryAction: compare_profiles_before_reload`, sem conteúdo do perfil.
  Não há retry automático nem cache de sucesso para essa tentativa.
- Antes dessa correção, `agent_profile_sync_success` também aparecia após uma
  gravação ignorada; não use esse evento histórico como prova de convergência.

Consulte a revisão do catálogo e a auditoria, quando disponível. A ausência de
revisões históricas não prova ausência de edições: registros anteriores à
auditoria podem não ter histórico. Não registre valores pessoais em logs.

## Recuperação sem perda de dados

1. Na instalação afetada, confira o agente e o servidor. Preserve em local
   protegido os dados e rascunhos que precisará consultar depois da decisão.
   A comparação não cria um backup das opções descartadas.
2. Com a sessão do próprio agente, abra **Perfil do agente → Comparar com o
   servidor**. A consulta lê `GET /api/v1/agents/catalog/{agentId}`. Não é
   preciso salvar para provocar um conflito. Se veio de **Salvar perfil**, a
   edição já foi salva localmente. Cancelar a comparação preserva essa edição.
3. Compare as versões e escolha o valor de cada diferença. **Neste computador**
   inclui as edições do formulário. **No servidor** mostra o catálogo consultado.
   Escolher um valor vazio pode apagar um campo opcional. Em **Revisar escolhas**,
   confira o resultado e onde será salvo. Volte para corrigir ou cancele se
   houver dúvida.
4. Ao confirmar, se o resultado já corresponde ao catálogo, só a instalação
   precisa ser atualizada. Para enviar mudanças, mantenha o agente conectado.
   O `PATCH /api/v1/agents/{agentId}/profile` usa a versão comparada do servidor
   em `expectedProfileVersion` (por exemplo, 9 quando o agente ainda está em 8).
   O agente verifica a configuração local antes do envio e relê o catálogo
   para conferir conteúdo e versão antes de gravá-los juntos na instalação.
5. Confira o conteúdo e a versão persistidos ao reabrir o perfil. No próximo
   registro normal, verifique que o aviso não reaparece para o mesmo agente.

Em conflito de versão (409), resposta incerta ou falha ao salvar localmente,
mantenha o formulário aberto e compare de novo antes de enviar. Uma gravação no
hub pode ter sido concluída. Se o erro for `AGENT_DOCUMENT_CONFLICT`, confira
o CPF/CNPJ e a identidade da instalação. A comparação não transfere vínculos.

Em versões antigas sem essa tela, compare a cópia local com o catálogo por
leitura autenticada. Use **Recarregar do servidor** somente se puder substituir
os dados locais. Preserve à parte as edições que precisar reaplicar.

O [teste de reconciliação HTTP](../../tests/integration/agent_self_profile_http.integration.test.ts)
cobre edição concorrente, recusa da versão antiga, nova leitura e gravação
condicional com remoção explícita de um campo opcional.

O hub não tem acesso à configuração em disco do agente nem pode decidir quais
edições locais não sincronizadas descartar. A recuperação exige acesso ao agente
afetado; atualizar somente o servidor não corrige automaticamente seu snapshot.

## Investigação de 2026-11-08

O agente identificado nos diagnósticos pelo hash `b4d1226c32` enviava versão 8;
consulta somente leitura confirmou versão 9 no servidor, com
`profileUpdatedAt=2026-09-09T12:26:11.774Z`, sem revisões na tabela de auditoria.
Não é possível atribuir a origem da versão 9 com esse histórico. Nenhum conteúdo
de produção foi sobrescrito; a convergência depende da comparação local acima.

A instalação local consultada somente para identidade e metadados usa outro
agente (`3480efe56a`), com versão 46. Ela não é o alvo do incidente 8/9.

## Perfil local inválido no RPC de leitura

Se `agent_profile_sync_failed` registrar `AGENT_PROFILE_SYNC_RPC_ERROR`,
RPC `-32602` e `invalid_params`, examine a causa técnica. Quando ela lista
erros cadastrais, o agente pode ter recusado a construção do próprio perfil
durante `agent.getProfile`. Repetir o RPC com os mesmos dados não corrige
essa validação. Outros erros `-32602` podem ter causas diferentes.

No incidente de 2026-12-09, o agente `c73ec1ec28` reportou campos obrigatórios
ausentes ou inválidos. O catálogo estava na versão 0, sem data de atualização
do perfil e sem revisões, e também não continha os campos necessários para
restaurar o cadastro. Na instalação correspondente, preserve a configuração
local, confira os dados com o responsável e corrija os campos indicados.
Depois de salvar, confirme o novo registro e a sincronização para essa mesma
identidade. Confira a versão e a data persistidas no catálogo.

Na mesma publicação, `b4d1226c32` voltou a anunciar a versão 8. O catálogo
permanecia em 9, com a mesma data registrada em novembro. Para esse agente,
siga a recuperação por comparação de versões acima. A confirmação de um dos
incidentes não encerra o outro.
