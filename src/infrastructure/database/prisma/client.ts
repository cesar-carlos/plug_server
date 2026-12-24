import { PrismaClient } from "@prisma/client";
import type { Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

import { env } from "../../../shared/config/env";
import { logger } from "../../../shared/utils/logger";

type PgAdapter = Awaited<ReturnType<PrismaPg["connect"]>>;
type Pool = ReturnType<PgAdapter["underlyingDriver"]>;

// Expose the driver's pool for hot projections only. Prisma still owns its
// creation, error handlers, shutdown and replacement after a reconnect.
class HubPrismaPg extends PrismaPg {
  pool?: Pool;

  override async connect(): Promise<PgAdapter> {
    const adapter = await super.connect();
    this.pool = adapter.underlyingDriver();
    return adapter;
  }
}

interface Database {
  readonly client: PrismaClient;
  readonly adapter: HubPrismaPg;
}

declare global {
  var prismaDatabaseSingleton: Database | undefined;
}

/**
 * Resolves the Prisma log levels to emit as **events** (not stdout). Production
 * stays narrow to avoid noise from slow-query warnings on transient spikes;
 * non-production includes `warn` so developers see actionable hints during
 * local work.
 */
const resolveLogDefinitions = (): Prisma.LogDefinition[] => {
  if (process.env.NODE_ENV === "production") {
    return [{ level: "error", emit: "event" }];
  }
  return [
    { level: "warn", emit: "event" },
    { level: "error", emit: "event" },
  ];
};

const createDatabase = (): Database => {
  const adapter = new HubPrismaPg({ connectionString: env.databaseUrl });
  /**
   * Cast is needed because `PrismaClient`'s generic log type is computed from
   * the literal `log` array supplied at construction time; passing an
   * `LogDefinition[]` whose contents are dynamic resolves to a union the
   * `$on` overload cannot narrow. The runtime contract is unchanged.
   */
  const client = new PrismaClient({
    adapter,
    log: resolveLogDefinitions(),
  });
  client.$on("warn" as never, (event: Prisma.LogEvent) => {
    logger.warn("prisma_warn", {
      message: event.message,
      target: event.target,
    });
  });
  client.$on("error" as never, (event: Prisma.LogEvent) => {
    logger.error("prisma_error", {
      message: event.message,
      target: event.target,
    });
  });
  return { client, adapter };
};

const database = globalThis.prismaDatabaseSingleton ?? createDatabase();
export const prismaClient = database.client;

if (process.env.NODE_ENV !== "production") {
  globalThis.prismaDatabaseSingleton = database;
}

export const getPrismaPool = async (): Promise<Pool> => {
  const { adapter } = database;
  if (!adapter.pool || adapter.pool.ending) await prismaClient.$connect();
  if (!adapter.pool || adapter.pool.ending) throw new Error("Database pool unavailable");
  return adapter.pool;
};
