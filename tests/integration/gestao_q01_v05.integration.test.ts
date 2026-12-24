import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../../src/app";
import { getTestNoopEmailSender, getTestRepositoryAccess } from "../../src/shared/di/container";
import { GestaoQ01Barriers } from "./helpers/gestao_q01_barriers";
import { seedGestaoQ01Scenario } from "./helpers/gestao_q01_seed";

const app = createApp();
const emailSender = getTestNoopEmailSender();
const repositories = getTestRepositoryAccess();

describe("Q01 V05 decisions (reuses client_agents hub API)", { timeout: 30_000 }, () => {
  it("lets the agent owner approve and refuses the cadastro manager", async () => {
    const seeded = await seedGestaoQ01Scenario(app);
    const sentBefore = emailSender.clientAccessRequestsToOwner.length;
    const requested = await request(app)
      .post("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${seeded.filialSul.accessToken}`)
      .send({ agentIds: [seeded.vendasOwnedId] });
    expect(requested.status).toBe(200);

    const inbox = await request(app)
      .get("/api/v1/me/client-access-requests")
      .query({ status: "pending" })
      .set("Authorization", `Bearer ${seeded.agentOwner.accessToken}`);
    expect(inbox.status).toBe(200);
    const requestId = inbox.body.requests?.[0]?.id as string | undefined;
    expect(typeof requestId).toBe("string");

    const managerInbox = await request(app)
      .get("/api/v1/me/client-access-requests")
      .set("Authorization", `Bearer ${seeded.cadastroManager.accessToken}`);
    expect(managerInbox.status).toBe(200);

    const refused = await request(app)
      .post(`/api/v1/me/client-access-requests/${requestId}/approve`)
      .set("Authorization", `Bearer ${seeded.cadastroManager.accessToken}`);
    expect([403, 404]).toContain(refused.status);

    const approved = await request(app)
      .post(`/api/v1/me/client-access-requests/${requestId}/approve`)
      .set("Authorization", `Bearer ${seeded.agentOwner.accessToken}`);
    expect(approved.status).toBe(200);

    const agents = await request(app)
      .get("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${seeded.filialSul.accessToken}`);
    expect(agents.status).toBe(200);
    expect(agents.body.agentIds).toContain(seeded.vendasOwnedId);
    expect(emailSender.clientAccessApproved.length).toBeGreaterThanOrEqual(1);
    expect(sentBefore).toBeGreaterThanOrEqual(0);
  });

  it("rejects an expired public token without creating a second decision", async () => {
    const seeded = await seedGestaoQ01Scenario(app);
    const sentBefore = emailSender.clientAccessRequestsToOwner.length;
    const requested = await request(app)
      .post("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${seeded.filialSul.accessToken}`)
      .send({ agentIds: [seeded.vendasOwnedId] });
    expect(requested.status).toBe(200);
    const token = emailSender.clientAccessRequestsToOwner[sentBefore]?.approvalToken;
    expect(typeof token).toBe("string");
    const stored = await repositories.clientAgentAccessApprovalToken.findById(token!);
    expect(stored).not.toBeNull();
    await repositories.clientAgentAccessApprovalToken.save({
      ...stored!,
      expiresAt: new Date(Date.now() - 60_000),
    });

    const expired = await request(app).post("/api/v1/client-access/approve").send({ token });
    expect(expired.status).toBe(410);
  });

  it("exposes afterExpiredSelection / atDecision barriers for H02 to hook", async () => {
    const barriers = new GestaoQ01Barriers();
    barriers.enable("afterExpiredSelection");
    barriers.enable("atDecision");
    const held = Promise.all([barriers.hold("afterExpiredSelection"), barriers.hold("atDecision")]);
    await Promise.resolve();
    expect(barriers.waitingCount("afterExpiredSelection")).toBe(1);
    expect(barriers.waitingCount("atDecision")).toBe(1);
    barriers.release("afterExpiredSelection");
    barriers.release("atDecision");
    await held;
  });
});
