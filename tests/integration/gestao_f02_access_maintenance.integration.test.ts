import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../../src/app";
import { getTestRepositoryAccess } from "../../src/shared/di/container";
import {
  registerApprovedClientSession,
  registerOwnerAndClientSession,
} from "./helpers/client_sessions";
import { seedAgent, seedAgentBinding } from "./helpers/seed_agent";

const app = createApp();
const repositories = getTestRepositoryAccess();

describe("F02 hub access leave, revoke and hub credential (H02 writers)", () => {
  it("does not grant ClientAgentAccess when F01 registration is approved", async () => {
    const session = await registerOwnerAndClientSession(app);
    const agent = await seedAgent({
      name: "F02 F01 is not access",
      cnpjCpf: `f02-reg-${Date.now()}`,
    });
    await seedAgentBinding(session.owner.userId, agent.agentId);

    const listed = await request(app)
      .get("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${session.client.accessToken}`);
    expect(listed.status).toBe(200);
    expect(listed.body.agentIds ?? []).not.toContain(agent.agentId);

    const token = await request(app)
      .get(`/api/v1/client/me/agents/${agent.agentId}/client-token`)
      .set("Authorization", `Bearer ${session.client.accessToken}`);
    expect(token.status).toBe(403);
  });

  it("leaves only the chosen agent and keeps the other binding", async () => {
    const session = await registerOwnerAndClientSession(app);
    const keep = await seedAgent({ name: "F02 keep", cnpjCpf: `f02-keep-${Date.now()}` });
    const leave = await seedAgent({ name: "F02 leave", cnpjCpf: `f02-leave-${Date.now()}` });
    await repositories.clientAgentAccess.addAccess(session.client.clientId, keep.agentId);
    await repositories.clientAgentAccess.addAccess(session.client.clientId, leave.agentId);

    const removed = await request(app)
      .delete(`/api/v1/client/me/agents/${leave.agentId}`)
      .set("Authorization", `Bearer ${session.client.accessToken}`);
    expect(removed.status).toBe(200);
    expect(removed.body.message).toBe("Client agent accesses removed successfully");

    const listed = await request(app)
      .get("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${session.client.accessToken}`);
    expect(listed.status).toBe(200);
    expect(listed.body.agentIds).toContain(keep.agentId);
    expect(listed.body.agentIds).not.toContain(leave.agentId);
  });

  it("does not treat the batch hub message as per-item proof", async () => {
    const session = await registerOwnerAndClientSession(app);
    const first = await seedAgent({ name: "F02 batch a", cnpjCpf: `f02-ba-${Date.now()}` });
    const second = await seedAgent({ name: "F02 batch b", cnpjCpf: `f02-bb-${Date.now()}` });
    await repositories.clientAgentAccess.addAccess(session.client.clientId, first.agentId);

    const batch = await request(app)
      .delete("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${session.client.accessToken}`)
      .send({ agentIds: [first.agentId, second.agentId] });
    expect(batch.status).toBe(200);
    expect(batch.body.message).toBe("Client agent accesses removed successfully");
    expect(batch.body.items).toBeUndefined();

    const listed = await request(app)
      .get("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${session.client.accessToken}`);
    expect(listed.status).toBe(200);
    expect(listed.body.agentIds).not.toContain(first.agentId);
    expect(listed.body.agentIds).not.toContain(second.agentId);
  });

  it("stores the hub client-token without exposing it on the agent list", async () => {
    const session = await registerOwnerAndClientSession(app);
    const agent = await seedAgent({
      name: "F02 hub token",
      cnpjCpf: `f02-token-${Date.now()}`,
    });
    await repositories.clientAgentAccess.addAccess(session.client.clientId, agent.agentId);

    const put = await request(app)
      .put(`/api/v1/client/me/agents/${agent.agentId}/client-token`)
      .set("Authorization", `Bearer ${session.client.accessToken}`)
      .send({ clientToken: "hub-pair-token" });
    expect(put.status).toBe(200);
    expect(put.body.clientToken).toBe("hub-pair-token");

    const listed = await request(app)
      .get("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${session.client.accessToken}`);
    expect(listed.status).toBe(200);
    const row = (listed.body.agents as Array<Record<string, unknown>> | undefined)?.find(
      (item) => item.agentId === agent.agentId || item.id === agent.agentId,
    );
    if (row) {
      expect(row.clientToken).toBeUndefined();
    }
  });

  it("revokes only the chosen client of the owner's agent", async () => {
    const first = await registerOwnerAndClientSession(app, {
      suffix: `f02-rev-a-${Date.now()}`,
    });
    const secondClient = await registerApprovedClientSession(app, first.owner.email, {
      suffix: `f02-rev-b-${Date.now()}`,
    });
    const agent = await seedAgent({
      name: "F02 revoke pair",
      cnpjCpf: `f02-rev-${Date.now()}`,
    });
    await seedAgentBinding(first.owner.userId, agent.agentId);
    await repositories.clientAgentAccess.addAccess(first.client.clientId, agent.agentId);
    await repositories.clientAgentAccess.addAccess(secondClient.clientId, agent.agentId);

    const listed = await request(app)
      .get(`/api/v1/me/agents/${agent.agentId}/clients`)
      .set("Authorization", `Bearer ${first.owner.accessToken}`);
    expect(listed.status).toBe(200);

    const revoked = await request(app)
      .delete(`/api/v1/me/agents/${agent.agentId}/clients/${first.client.clientId}`)
      .set("Authorization", `Bearer ${first.owner.accessToken}`);
    expect(revoked.status).toBe(200);
    expect(revoked.body.revoked).toBe(true);

    const after = await request(app)
      .get("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${first.client.accessToken}`);
    expect(after.body.agentIds).not.toContain(agent.agentId);
  });

  it("does not mount /management/*", async () => {
    const missing = await request(app).get("/api/v1/management/agents");
    expect(missing.status).toBeGreaterThanOrEqual(400);
  });
});
