# Administração pelo Visão Gerencial

As sete rotas usam o prefixo `/api/v1`, PostgreSQL e a sessão vigente de um User administrador. O servidor confere conta, papel e versões de autoridade e credenciais. Credenciais de instalação, Client e concessão MCP não habilitam a central global. O painel ainda exige administrador local. Cada aplicação aplica seu próprio controle.

## Consultas

As listas usam `page` a partir de 1 e `pageSize` entre 1 e 100, com padrão 25. A resposta contém `success`, `data.items`, `data.page`, `data.pageSize` e `data.total`. Cada item traz `id`, `label`, `status`, `revision` e, quando aplicável, `ownerId` ou `agentId`. Não guarde o resultado em cache compartilhado.

| Rota                          | Consulta                                                                                                                                       |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/directory`        | `kind=users`, `clients`, `agents` ou `registrations`. A fila inclui cadastros User pendentes com aprovação válida. Busca opcional em `search`. |
| `GET /admin/activity/audit`   | Metadados dos eventos registrados. Busca exata por tipo de evento ou ID de agente, autor ou requisição. O corpo do evento permanece privado.   |
| `GET /admin/activity/devices` | Inscrições Web Push, com busca pelo UUID da instalação ou do Client. A versão é a data de atualização. A lista omite endpoint e chaves.        |

## Decisões

Releia o registro antes de confirmar. Envie a revisão observada. As escritas retornam 204 após confirmação. Em 409 ou resposta incerta, atualize a lista antes de uma nova decisão. A aplicação nunca deve repetir automaticamente uma transferência.

| Rota                                                   | Corpo e efeito                                                                                                                                                                                                          |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/registrations/{userId}/decision`          | `revision` e `decision` igual a `approve` ou `reject`. Consome a mesma aprovação usada pelo e-mail. O envio da notificação ocorre depois da decisão.                                                                    |
| `POST /admin/agents/{agentId}/transfer`                | `revision` e `newOwnerId`. Exige agente inativo e sem sessão vigente e um novo titular ativo. Encerra pedidos pendentes ou aprovados, revoga vínculos e invalida a autorização técnica anterior. O agente fica inativo. |
| `POST /admin/agents/{agentId}/reactivate`              | `revision`. Exige agente inativo e desconectado com titular ativo. Preserva vínculos que ainda existem. Após transferência, o novo titular precisa recuperar a instalação na loja e autorizar novamente os Clients.     |
| `POST /admin/activity/devices/{installationId}/revoke` | `clientId` e `revision` ISO UTC com milissegundos. Remove a inscrição observada e cancela entregas pendentes na mesma transação. Não encerra sessões nem apaga cópias locais.                                           |

Uma transferência não altera o cadastro fiscal ou as concessões de outros sistemas. Antes de voltar a coletar, confira a titularidade no painel e as permissões comerciais.

## Verificação

Confira [diretório e transferência](../../tests/integration/admin_directory.integration.test.ts) e [auditoria e avisos](../../tests/integration/admin_activity.integration.test.ts). Os casos persistentes usam banco descartável `admin_directory_test` em 127.0.0.1, modo de teste, Prisma e envio de e-mail desativado. A integração com instalações reais e múltiplas réplicas exige ensaio separado. Nenhuma migração nova é necessária no hub.
