/**
 * Isolated I02 harness has no operational .env. Memory mode never connects.
 * Prisma/$queryRaw is not this slice — do not call a skip V05.
 */
if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = "test";
}
if (!process.env.CONTAINER_PERSISTENCE_MODE?.trim()) {
  process.env.CONTAINER_PERSISTENCE_MODE = "memory";
}
if (!process.env.CONTAINER_EMAIL_SENDER_MODE?.trim()) {
  process.env.CONTAINER_EMAIL_SENDER_MODE = "noop";
}
if (!process.env.DATABASE_URL?.trim()) {
  process.env.DATABASE_URL = "postgres://i02:i02@127.0.0.1:5432/gestao_i02_hub_unused_test";
  process.env.GESTAO_I02_PLACEHOLDER_DATABASE = "true";
}
