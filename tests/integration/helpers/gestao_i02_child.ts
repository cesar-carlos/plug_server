/**
 * Isolated I02 hub process. Memory persistence, management opt-in only.
 * Not production compose. Seeds Q01 active accounts for the MCP two-process slice.
 */
const applyIsolatedEnv = (): void => {
  process.env.NODE_ENV = "test";
  process.env.CONTAINER_PERSISTENCE_MODE = "memory";
  process.env.CONTAINER_EMAIL_SENDER_MODE = "noop";
  if (!process.env.DATABASE_URL?.trim()) {
    process.env.DATABASE_URL = "postgres://i02:i02@127.0.0.1:5432/gestao_i02_hub_unused_test";
  }
};

applyIsolatedEnv();

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { gestaoI02HubPort, GESTAO_I02_HUB_HOST } from "./gestao_i02_ports";
import type { GestaoI02SeededScenario } from "./gestao_i02_seed";

const writeStdoutLine = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

const writeStderrLine = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

const json = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
};

const handleIsolated = (
  request: IncomingMessage,
  response: ServerResponse,
  fixture: GestaoI02SeededScenario,
  port: number,
  managementRoutesMounted: boolean,
): boolean => {
  const url = request.url ?? "";
  const path = url.split("?")[0] ?? "";
  if (request.method === "GET" && path === "/__i02/health") {
    json(response, 200, {
      isolated: true,
      productionCompose: false,
      managementRoutesMounted,
      persistence: "memory",
      port,
      prisma: false,
    });
    return true;
  }
  if (request.method === "GET" && path === "/__i02/fixture") {
    json(response, 200, {
      password: fixture.password,
      agentOwner: fixture.agentOwner,
      cadastroManager: fixture.cadastroManager,
      matriz: fixture.matriz,
      filialSul: fixture.filialSul,
      vendasOwnedId: fixture.vendasOwnedId,
      tetoAgentId: fixture.tetoAgentId,
    });
    return true;
  }
  return false;
};

const bootstrap = async (): Promise<void> => {
  const port = gestaoI02HubPort();
  const { registerHttpRateLimits } =
    await import("../../../src/presentation/http/middlewares/rate_limit.middleware");
  registerHttpRateLimits();
  const { createApp } = await import("../../../src/app");
  const app = createApp();
  const { seedGestaoI02Scenario } = await import("./gestao_i02_seed");
  const { env } = await import("../../../src/shared/config/env");
  const managementRoutesMounted = env.managementOrigins.size > 0;
  const fixture = await seedGestaoI02Scenario(app);
  if (process.env.GESTAO_I02_SEED_ADMIN === "true" && managementRoutesMounted) {
    const { seedAdminUser } = await import("./seed_agent");
    await seedAdminUser(app, { email: "admin-f09@fixture.test", password: fixture.password });
  }
  const server = createServer((request, response) => {
    if (handleIsolated(request, response, fixture, port, managementRoutesMounted)) {
      return;
    }
    app(request, response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, GESTAO_I02_HUB_HOST, () => resolve());
  });
  writeStdoutLine(`TEST_SERVER_READY http://${GESTAO_I02_HUB_HOST}:${port}`);
  const shutdown = (): void => {
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
};

void bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  writeStderrLine(`TEST_SERVER_ERROR ${message}`);
  process.exit(1);
});
