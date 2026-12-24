import request from "supertest";
import { describe, expect, it } from "vitest";

import { GESTAO_I03_HUB_COVERAGE } from "../../src/application/management/i03_coverage.v1";
import { createApp } from "../../src/app";
import { buildHubServerCapabilities } from "../../src/shared/constants/agent_transport_contract";
import { env } from "../../src/shared/config/env";
import { getTestRepositoryAccess } from "../../src/shared/di/container";
import { registerOwnerAndClientSession } from "./helpers/client_sessions";
import { seedAgent, seedAgentBinding } from "./helpers/seed_agent";

const app = createApp();
const repositories = getTestRepositoryAccess();

describe("I03 hub coverage (not H066 closed, production no-op)", () => {
  it("keeps /management/* unmounted and does not declare delivery or H066 closed", async () => {
    expect(GESTAO_I03_HUB_COVERAGE.managementRoutesMounted).toBe(false);
    expect(GESTAO_I03_HUB_COVERAGE.h066Closed).toBe(false);
    expect(GESTAO_I03_HUB_COVERAGE.firstFunctionalDelivery).toBe(false);
    expect(GESTAO_I03_HUB_COVERAGE.integralAcceptance).toBe(false);
    expect(GESTAO_I03_HUB_COVERAGE.productionNoop).toBe(true);
    expect(GESTAO_I03_HUB_COVERAGE.updateReturn).toBe("skip");
    expect(GESTAO_I03_HUB_COVERAGE.skipIsNotPass).toBe(true);

    const missing = await request(app).get("/api/v1/management/agents");
    expect(missing.status).toBeGreaterThanOrEqual(400);
    const decision = await request(app).post("/api/v1/management/access-requests");
    expect(decision.status).toBeGreaterThanOrEqual(400);
  });

  it("keeps I/O homologation off and does not advertise agentActions", () => {
    expect(env.enableActionIoHomologation).toBe(false);
    expect(buildHubServerCapabilities().extensions).not.toHaveProperty("agentActions");
  });

  it("returns hub 503 for RPC without a live socket and does not close H066", async () => {
    const session = await registerOwnerAndClientSession(app);
    const agent = await seedAgent({
      name: "I03 offline rpc",
      cnpjCpf: `i03-rpc-${Date.now()}`,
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
    expect(health.status).toBe(503);
    expect(GESTAO_I03_HUB_COVERAGE.h066Closed).toBe(false);
  });
});

describe("I03 hub skips (skip ≠ pass)", () => {
  it.skip("V21 update/return with CI image (no image; skip ≠ pass)", () => {
    expect(process.env.GESTAO_I03_CI_IMAGE).toBe("ready");
    expect.fail("CI image and online expansion are not available");
  });

  it.skip("H066 live RPC with all R lines (no socket; skip ≠ pass)", () => {
    expect(process.env.GESTAO_I03_LIVE_SOCKET).toBe("1");
    expect.fail("live socket is not available; H066 is not closed");
  });

  it.skip("Prisma two replicas (skip ≠ pass)", () => {
    expect(process.env.GESTAO_I03_PRISMA_REPLICAS).toBe("2");
    expect.fail("two Prisma replicas are not available");
  });

  it.skip("F10 Windows/plug_agente (skip ≠ pass)", () => {
    expect(process.env.GESTAO_I03_PLUG_AGENTE).toBe("ready");
    expect.fail("Windows/plug_agente cooperation is not available");
  });
});
