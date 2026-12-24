import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../../src/app";
import { buildHubServerCapabilities } from "../../src/shared/constants/agent_transport_contract";
import { env } from "../../src/shared/config/env";
import { getTestRepositoryAccess } from "../../src/shared/di/container";
import { registerOwnerAndClientSession } from "./helpers/client_sessions";
import { seedAgent, seedAgentBinding } from "./helpers/seed_agent";

const app = createApp();
const repositories = getTestRepositoryAccess();

describe("F04 hub diagnosis H072/H074–H077 and H066 R001/R002/R023 (V16)", () => {
  it("distinguishes ping, live, redis, ready and overall health", async () => {
    const ping = await request(app).get("/api/v1/ping");
    const live = await request(app).get("/api/v1/health/live");
    const redis = await request(app).get("/api/v1/health/redis");
    const ready = await request(app).get("/api/v1/health/ready");
    const overall = await request(app).get("/api/v1/health");

    expect(ping.status).toBe(200);
    expect(ping.body.message).toBe("pong");
    expect(ping.body.mode).toBeUndefined();
    expect(ping.body.checks).toBeUndefined();

    expect(live.status).toBe(200);
    expect(live.body.mode).toBe("live");
    expect(live.body.checks).toBeUndefined();

    expect(redis.status).toBe(200);
    expect(redis.body.status).toBe("ok");
    expect(redis.body.modules.adapter.reason).toBe("skipped");

    expect(ready.status).toBe(200);
    expect(ready.body.mode).toBe("ready");
    expect(ready.body.checks.database).toBe(true);

    expect(overall.status).toBe(ready.status);
    expect(overall.body.checks.database).toBe(true);
    expect(overall.body.mode).toBe("ready");
  });

  it("keeps ENABLE_ACTION_IO_HOMOLOGATION off and does not advertise agentActions", () => {
    expect(env.enableActionIoHomologation).toBe(false);
    expect(buildHubServerCapabilities().extensions).not.toHaveProperty("agentActions");
    expect(env.nodeEnv === "production" ? env.enableActionIoHomologation : false).toBe(false);
  });

  it("requires auth for commands and returns hub 503 when the socket bridge is absent", async () => {
    const unauth = await request(app)
      .post("/api/v1/agents/commands")
      .send({
        agentId: randomUUID(),
        command: { jsonrpc: "2.0", id: "h", method: "agent.getHealth", params: {} },
      });
    expect(unauth.status).toBe(401);

    const session = await registerOwnerAndClientSession(app);
    const agent = await seedAgent({
      name: "F04 offline health",
      cnpjCpf: `f04-health-${Date.now()}`,
    });
    await seedAgentBinding(session.owner.userId, agent.agentId);
    await repositories.clientAgentAccess.addAccess(session.client.clientId, agent.agentId);

    const health = await request(app)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${session.client.accessToken}`)
      .send({
        agentId: agent.agentId,
        command: { jsonrpc: "2.0", id: "h1", method: "agent.getHealth", params: {} },
      });
    // Isolated createApp has no socket bridge. This 503 is hub unavailability,
    // distinct from ping/live 200 and from HTTP 200 + JSON-RPC agent_offline.
    expect(health.status).toBe(503);
    expect(health.body.code).toBe("SERVICE_UNAVAILABLE");

    const profile = await request(app)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${session.client.accessToken}`)
      .send({
        agentId: agent.agentId,
        command: { jsonrpc: "2.0", id: "p1", method: "agent.getProfile", params: {} },
      });
    expect(profile.status).toBe(503);

    const discover = await request(app)
      .post("/api/v1/agents/commands")
      .set("Authorization", `Bearer ${session.client.accessToken}`)
      .send({
        agentId: agent.agentId,
        command: { jsonrpc: "2.0", id: "d1", method: "rpc.discover", params: {} },
      });
    expect(discover.status).toBe(503);
  });

  it("does not mount /management/*", async () => {
    const missing = await request(app).get("/api/v1/management/agents");
    expect(missing.status).toBeGreaterThanOrEqual(400);
  });

  it.skip("V16 live agent socket returning HTTP 200 + JSON-RPC (no agent fixture; skip ≠ pass)", () => {
    expect(process.env.GESTAO_F04_LIVE_AGENT).toBe("1");
    expect.fail("live agent socket is not available in this worktree");
  });

  it.skip("V16 connection observed on another Prisma replica (no two-replica fixture; skip ≠ pass)", () => {
    expect(process.env.GESTAO_F04_PRISMA_REPLICAS).toBe("2");
    expect.fail("two Prisma replicas are not available in this worktree");
  });
});
