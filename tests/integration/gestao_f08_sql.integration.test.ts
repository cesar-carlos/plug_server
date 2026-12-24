import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../../src/app";
import { env } from "../../src/shared/config/env";
import { supportedAgentRpcMethods } from "../../src/shared/validators/agent_command";
import { getTestRepositoryAccess } from "../../src/shared/di/container";
import { registerOwnerAndClientSession } from "./helpers/client_sessions";
import { seedAgent, seedAgentBinding } from "./helpers/seed_agent";
import { GESTAO_F08_RPC } from "../../src/application/management/f08_sql_policy.v1";

const app = createApp();
const repositories = getTestRepositoryAccess();

describe("F08 hub SQL H066 R015–R022 (V10 / V16 / V20)", () => {
  it("keeps F08 RPC methods in the pin validator", () => {
    expect(GESTAO_F08_RPC.every((method) => supportedAgentRpcMethods.includes(method))).toBe(true);
  });

  it("requires auth for SQL commands and returns hub 503 without a live socket", async () => {
    const unauth = await request(app)
      .post("/api/v1/agents/commands")
      .send({
        agentId: randomUUID(),
        command: {
          jsonrpc: "2.0",
          id: "q",
          method: "sql.execute",
          params: { sql: "select 1", database: "VENDAS" },
        },
      });
    expect(unauth.status).toBe(401);

    const session = await registerOwnerAndClientSession(app);
    const agent = await seedAgent({
      name: "F08 sql offline",
      cnpjCpf: `f08-sql-${Date.now()}`,
    });
    await seedAgentBinding(session.owner.userId, agent.agentId);
    await repositories.clientAgentAccess.addAccess(session.client.clientId, agent.agentId);

    const authz = { Authorization: `Bearer ${session.client.accessToken}` };
    const execute = await request(app)
      .post("/api/v1/agents/commands")
      .set(authz)
      .send({
        agentId: agent.agentId,
        command: {
          jsonrpc: "2.0",
          id: "e1",
          method: "sql.execute",
          params: { sql: "SELECT 1" },
        },
      });
    // Isolated createApp has no F04 live socket. 503 is hub unavailability,
    // not a certified engine result and not HTTP 200 + JSON-RPC.
    expect(execute.status).toBe(503);
    expect(execute.body.code).toBe("SERVICE_UNAVAILABLE");

    const batch = await request(app)
      .post("/api/v1/agents/commands")
      .set(authz)
      .send({
        agentId: agent.agentId,
        command: {
          jsonrpc: "2.0",
          id: "b1",
          method: "sql.executeBatch",
          params: { commands: [{ sql: "SELECT 1" }] },
        },
      });
    expect(batch.status).toBe(503);

    const cancel = await request(app)
      .post("/api/v1/agents/commands")
      .set(authz)
      .send({
        agentId: agent.agentId,
        command: {
          jsonrpc: "2.0",
          id: "c1",
          method: "sql.cancel",
          params: { execution_id: "exec-f08" },
        },
      });
    expect(cancel.status).toBe(503);
  });

  it("does not mount /management/* and keeps I/O homologation off", async () => {
    expect(env.enableActionIoHomologation).toBe(false);
    const missing = await request(app).get("/api/v1/management/agents");
    expect(missing.status).toBeGreaterThanOrEqual(400);
  });

  it.skip("V16 live F04 agent socket returning HTTP 200 + JSON-RPC (not assumed; skip ≠ pass)", () => {
    expect(process.env.GESTAO_F08_LIVE_SOCKET).toBe("1");
    expect.fail("F04 live socket is not assumed in this worktree");
  });

  it.skip("V20 real PostgreSQL/MSSQL/SQL Anywhere engine (no private fixture; skip ≠ pass)", () => {
    expect(process.env.GESTAO_F08_REAL_ENGINE).toBe("1");
    expect.fail("real engines are not available in this worktree");
  });
});
