# Migrações de gestão em uma instalação existente

A implantação da gestão continua independente do aceite de produção. O operador usa o checkout testado, as dependências instaladas, o PostgreSQL direto e uma conta de migração. Nunca execute esta etapa no startup da API. Garanta backup restaurável, monitore bloqueios, replicação e espaço para WAL e índices. Execute apenas um migrador por banco. Não use pool de transações na sessão de migração.

## Escolher o caminho

- Em uma base vazia, use `npm run db:migrate:deploy`. O mesmo comando continua disponível após a contração. O comando se recusa a aplicar o conjunto de gestão diretamente sobre a instalação anterior.
- Em uma instalação com o histórico completo até `20261215213000_provisional_cleanup`, use as fases abaixo. A expansão exige o schema `public`. Verifique o alvo de `DATABASE_URL` e a ausência de migrações com falha. Não execute `prisma migrate deploy` diretamente, pois ele ignora a guarda do projeto.
- Se as quatro primeiras migrações de gestão já constam como aplicadas em uma instalação anterior, valide o índice composto e passe à fase de contração. Histórico manual incompleto, drift ou falha anterior exigem revisão individual antes de continuar.

H01 adiciona UUIDs com default volátil em uma tabela existente. Executar esse DDL diretamente reescreve os pedidos. H02 exige uma rodada nos códigos e tenta eliminar uma constraint. O objeto criado na primeira versão é um índice único independente. Ele precisa permanecer enquanto o código antigo usa `ON CONFLICT(request_id)`, mas impede a gravação de nova rodada no código atual.

## 1. Expandir com a versão anterior atendendo

Mantenha as concessões MCP desligadas e execute `npm run db:migrate:expand`. Não direcione gravações ao código novo ainda.

- O migrador usa advisory lock de sessão, tenta os locks de metadados com `NOWAIT` e aborta em caso de disputa. O DDL inicial exige um lock exclusivo breve. O limite por instrução nessa fase é de dois segundos. Fora dela, o limite para aguardar locks é 500 ms e o limite por instrução é 60 segundos.
- Os UUIDs começam como colunas anuláveis. O default vale para novas linhas. O preenchimento das linhas antigas confirma até 250 por transação. Uma trigger temporária preenche a rodada dos códigos emitidos pela versão anterior.
- O migrador valida as constraints separadamente e cria índices nas tabelas existentes com `CONCURRENTLY`. As tabelas novas de gestão já recebem as duas alterações H03. Após a verificação dos índices, o Prisma registra as quatro migrações equivalentes com `migrate resolve --applied`. O migrador não altera o SQL histórico nem grava diretamente no histórico do Prisma.
- Se houver contenção, corrija a causa e repita a expansão. A tabela `_hub_management_expansion` identifica a fase retomável. Não remova a tabela, a trigger ou os índices durante a expansão.

Antes da contração, ainda é possível manter a aplicação antiga em operação e adiar o corte. O status do Prisma indicará a retirada do índice como pendente.

## 2. Preparar a versão de transição H02

A versão de transição usa a API do Hub `2ec5682aa65ccde821df40ceacd883c9e238feb3` e o [adaptador temporário de gravação](../../prisma/management-bridge.patch). Verifique se esse é o contrato anterior em execução. Outra base de código exige revisão própria. O objeto Git precisa estar no checkout. Compile a versão em separado e incorpore os arquivos modificados e novos ao artefato dessa etapa. Usar somente o commit de origem descartaria a adaptação.

```sh
npm run db:prepare:bridge
bridge="../plug_worktrees/plug_server/gestao-bridge-h02"
npm ci --prefix "$bridge" --include=dev
npm run db:generate --prefix "$bridge"
npm run build --prefix "$bridge"
```

O preparo cria um novo worktree e recusa sobrescrever um existente. Use uma URL local de compilação no Prisma. Aponte o processo para a instalação expandida somente na implantação. Não execute migrações com o checkout intermediário.

## 3. Trocar os escritores e concluir com tráfego ativo

1. Após a expansão, suba a versão de transição em outra porta. Use a [troca de upstream com verificação de prontidão](../infrastructure/nginx_production.md) do checkout atual. Enquanto a versão original drena, a versão de transição já recebe pedidos e decisões. Mantenha a gestão delegada desligada.
2. Verifique a drenagem de **todos** os processos, jobs, workers antigos do proxy e conexões que ainda possam chamar o escritor original. A versão de transição continua atendendo. Enquanto restar um escritor dependente de `ON CONFLICT(request_id)`, adie a contração. Não encerre requisições nem repita mutações.
3. Defina `MCP_MANAGEMENT_LEGACY_WRITERS_DRAINED` com o nome exato do banco apenas para `npm run db:migrate:contract` no checkout atual. A confirmação é operacional. O migrador confere o índice composto, elimina o anterior com `CONCURRENTLY` e retira a trigger auxiliar. Se falhar, mantenha a versão de transição, investigue a causa e retome o mesmo comando. O índice antigo pode já estar indisponível.
4. Após a contração, aplique `npm run db:migrate:deploy` para criar as quatro tabelas de [Datasets](../integrations/datasets.md). A migração aditiva `20261228163000_dataset_catalog` foi revisada separadamente e não altera as rodadas de acesso. Uma migração posterior ao contrato e ainda sem revisão bloqueia a primeira contração com `REVIEW_NEW_MIGRATIONS`.
5. Confira `npm run db:migrate:status`. Só após a conclusão, suba o Hub final em outra porta e repita a troca. Mantenha a versão intermediária até seus pedidos, jobs e conexões drenarem. Antes de ativar H03, confirme em dados isolados a nova rodada, a recusa do código anterior e a aprovação pelo código vigente.

### Garantias e retorno

Cada emissão pela versão de transição renova a rodada, a referência pública e a revisão na transação do pedido. Enquanto existir o índice original, substitui o código vigente conforme o contrato anterior. Após a retirada desse índice, preserva o histórico e grava pelo par pedido/rodada. A consulta ignora códigos anteriores, a decisão por código confere validade e rodada sob lock, e a expiração condicional não altera uma rodada posterior. Durante a drenagem final, a interface antiga continua sem as operações administrativas delegadas. Não direcione novos pedidos a ela após a troca.

Até iniciar a contração, o retorno ao Hub original ainda é possível. Depois disso, nunca volte ao escritor original. Se a troca para a versão final falhar antes da ativação administrativa, mantenha a versão de transição para o contrato anterior. A versão intermediária não atende a gestão nova. Depois de habilitar a gestão e emitir concessões, use correção compatível para a frente. Não apague rodadas, decisões ou concessões para forçar retorno. Preserve os processos em caso de resposta incerta e reconcilie a operação por leitura.

O procedimento elimina a pausa programada de escrita, mas não garante latência constante, migração de sessões WebSocket ou disponibilidade externa. Observe duração das transações, espera por DDL, disponibilidade das instâncias e respostas da borda em cada troca.

## Regressão local

Prepare e compile a versão intermediária conforme a seção 2. Aponte `DATABASE_URL` para um PostgreSQL descartável vazio em `127.0.0.1` com banco `gestao_stage_test`, sem parâmetros de URL. Execute `npm run test:management-expand`. A suíte cria o histórico anterior, insere 601 pares, provoca disputa de lock, confere a identidade física da tabela e executa o upsert antigo. Depois alterna os dois escritores Prisma compilados, exige gravação com o migrador ativo e confere a reabertura, a decisão e a expiração com códigos de rodadas distintas. A suíte deixa o banco para inspeção e exige outro banco vazio na próxima execução. A CI usa banco próprio.
