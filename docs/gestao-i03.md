# I03 — cobertura e retorno do hub

Execute `npm run test:gestao-i03` no perfil padrão e com recursos descartáveis.
A [suíte I03](../tests/integration/gestao_i03_cobertura.integration.test.ts)
confere o [inventário](../src/application/management/i03_coverage.v1.ts),
a ausência das rotas opcionais, a homologação de I/O desligada e a resposta
503 sem ponte Socket ativa.

O [ensaio V22](gestao-q01-harness.md#presença-acesso-e-recuperação) exige isolamento e
revogação em duas réplicas Prisma na suíte completa. O inventário estático
continua conservador e não certifica aceite. Atualização e retorno com imagens
da CI (V21), todos os métodos no agente real (H066) e instalação Windows
continuam pendentes.
Consulte as [pendências por caso](api/management_mcp.md#evidência-pendente-por-caso).
O ensaio de [troca no Nginx](infrastructure/nginx_production.md#troca-de-versão-sem-parar-o-proxy)
e o de [réplicas Q01](gestao-q01-harness.md) têm escopos próprios.
