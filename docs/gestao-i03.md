# I03 — cobertura e retorno do hub

Execute `npm run test:gestao-i03` no perfil padrão e com recursos descartáveis.
A [suíte I03](../tests/integration/gestao_i03_cobertura.integration.test.ts)
confere o [inventário](../src/application/management/i03_coverage.v1.ts),
a ausência das rotas opcionais, a homologação de I/O desligada e a resposta
503 sem ponte Socket ativa.

Os casos de atualização e retorno com imagens (V21), RPC ao vivo (H066),
duas réplicas Prisma e instalação Windows ficam ignorados em I03.
Consulte as [pendências por caso](api/management_mcp.md#evidência-pendente-por-caso).
O ensaio de [troca no Nginx](infrastructure/nginx_production.md#troca-de-versão-sem-parar-o-proxy)
e o de [réplicas Q01](gestao-q01-harness.md) têm escopos próprios.
