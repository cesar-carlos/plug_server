/**
 * Q01 worktree has no operational .env. Provide a disposable placeholder so
 * env.ts can parse. Memory-mode tests never connect. Prisma replica tests
 * still skip unless a real disposable DATABASE_URL is exported.
 */
if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = "test";
}
if (!process.env.DATABASE_URL?.trim()) {
  process.env.DATABASE_URL = "postgres://q01:q01@127.0.0.1:5432/gestao_q01_hub_unused_test";
  process.env.GESTAO_Q01_PLACEHOLDER_DATABASE = "true";
}
