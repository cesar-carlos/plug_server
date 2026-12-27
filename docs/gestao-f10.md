# F10 — instalação e perfil (hub)

Na raiz do hub, execute `npm run test:gestao-f10` com dados descartáveis.
A [suíte F10](../tests/integration/gestao_f10_instalacao.integration.test.ts)
exercita o perfil padrão sem as rotas opcionais de gestão.

- H024 verifica a reautenticação do proprietário, a recusa de token Agent e a reserva `SESSION_ACTIVE`.
- H064 distingue `agent-login` de registro. O login sozinho não cria propriedade.
- H065 verifica a identidade do agente e recusa versão antiga do perfil.

A rotação HTTP 200 confirma a troca de `installationVersion`. Confira
`profileVersion`, registro e [retirada do provisório](runbooks/agent_installation_recovery.md#conferir-o-resultado)
separadamente. O [ensaio distribuído](gestao-q01-harness.md#presença-acesso-e-recuperação)
exige `session_active` na segunda réplica e bloqueia H024 enquanto houver reserva.
Após a desconexão, espera a liberação no PostgreSQL, recupera uma vez e rejeita
o registro pelo socket anterior e a conexão com o JWT antigo em ambas as réplicas.
O novo par deve conseguir login e registro. O pareamento com instalador Windows
continua pendente. Veja também os [testes de sessão](../tests/integration/agent_session_policy.integration.test.ts).
