# Entrada para agentes do plug_server

Leia primeiro [governance.mdc](.cursor/rules/governance.mdc). Antes de editar,
carregue as regras universais e as aplicáveis em [.cursor/rules](.cursor/rules/).
Elas prevalecem sobre este guia. Não as duplique.

- Fluxo e qualidade — `git_workflow`, `testing`, `coding_standards`.
- Camadas — `architecture`, `domain_layer`, `project_structure`.
- Stack — `project_stack`, `typescript`, `security`, `performance`.
- Canais afetados — `express_api`, `websocket_api`. Todos os arquivos usam `.mdc`.

## Leitura por ajuste

O hub autentica, autoriza e encaminha. O agente executa. REST e Socket.IO
compartilham serviços. Confira o diff local e preserve o trabalho paralelo.

1. Busque o sintoma, método ou arquivo no [índice](docs/implementacoes.md).
   Exemplo na raiz — `rg -i 'provisional|session_active' docs/implementacoes.md`.
2. Abra só a seção, o código e o teste pertinentes. Em guias extensos, use
   `rg -n -i '^#{2,4} .*termo' caminho.md` e leia até o próximo título de nível
   igual ou superior.
3. Amplie conforme dependências, contratos ou riscos. Use o [catálogo](docs/README.md)
   se faltar um assunto. Consulte histórico, dumps e artefatos gerados sob demanda.

## Limites de publicação e SQL

[Persona-v2](contracts/persona-v2-release.json) permanece `ready: false`, com
Docker e publicação bloqueados. Para `sql.operation.execute/get/cancel`, consulte
[a regra Socket](.cursor/rules/websocket_api.mdc) e o
[contrato](docs/api/api_rest_bridge.md#persona-v2-sql-operation-contract-in-progress).
Exija agente autenticado e pronto com `sqlOperations` v1, desativado por padrão.
Preserve contratos, SQL e metadados do journal, inclusive contagens nulas.
Nunca reenvie por ACK nem recomende repetição após efeitos possíveis.
