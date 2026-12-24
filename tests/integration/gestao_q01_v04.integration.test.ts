import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../../src/app";
import { getTestNoopEmailSender } from "../../src/shared/di/container";
import { seedGestaoQ01Scenario } from "./helpers/gestao_q01_seed";

const app = createApp();
const emailSender = getTestNoopEmailSender();

describe("Q01 V04 requests (reuses client_agents hub API)", { timeout: 30_000 }, () => {
  it("creates one pending pair for Filial Sul and captures owner e-mail", async () => {
    const seeded = await seedGestaoQ01Scenario(app);
    const sentBefore = emailSender.clientAccessRequestsToOwner.length;

    const first = await request(app)
      .post("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${seeded.filialSul.accessToken}`)
      .send({ agentIds: [seeded.vendasOwnedId] });
    expect(first.status).toBe(200);
    expect(first.body.newRequests).toEqual([seeded.vendasOwnedId]);

    const second = await request(app)
      .post("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${seeded.filialSul.accessToken}`)
      .send({ agentIds: [seeded.vendasOwnedId] });
    expect(second.status).toBe(200);
    expect(second.body.newRequests ?? []).not.toContain(seeded.vendasOwnedId);
    expect(emailSender.clientAccessRequestsToOwner.length).toBeGreaterThan(sentBefore);
    const pending = await request(app)
      .get("/api/v1/client/me/agent-access-requests")
      .query({ status: "pending", search: seeded.vendasOwnedId })
      .set("Authorization", `Bearer ${seeded.filialSul.accessToken}`);
    expect(pending.status).toBe(200);
    expect(pending.body.count).toBe(1);
  });

  it("does not treat an incomplete page as absence of the request", async () => {
    const seeded = await seedGestaoQ01Scenario(app);
    const requestOwned = await request(app)
      .post("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${seeded.filialSul.accessToken}`)
      .send({ agentIds: [seeded.vendasOwnedId] });
    expect(requestOwned.status).toBe(200);

    const page = await request(app)
      .get("/api/v1/client/me/agent-access-requests")
      .query({ page: 1, pageSize: 1, status: "pending" })
      .set("Authorization", `Bearer ${seeded.filialSul.accessToken}`);
    expect(page.status).toBe(200);
    expect(page.body.count).toBe(1);
    expect(page.body.total).toBeGreaterThanOrEqual(1);
    expect(page.body.total === 0).toBe(false);
  });

  it("deduplicates repeated IDs in a batch", async () => {
    const seeded = await seedGestaoQ01Scenario(app);
    const sentBefore = emailSender.clientAccessRequestsToOwner.length;
    const response = await request(app)
      .post("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${seeded.filialSul.accessToken}`)
      .send({ agentIds: [seeded.vendasOwnedId, seeded.vendasOwnedId] });
    expect(response.status).toBe(200);
    expect(emailSender.clientAccessRequestsToOwner.length).toBeLessThanOrEqual(sentBefore + 1);
  });

  it("refuses a blocked client immediately", async () => {
    const seeded = await seedGestaoQ01Scenario(app);
    const response = await request(app)
      .post("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${seeded.blockedClient.accessToken}`)
      .send({ agentIds: [seeded.vendasOwnedId] });
    expect(response.status).toBe(403);
  });

  it("isolates client HTTP from the owner inbox", async () => {
    const seeded = await seedGestaoQ01Scenario(app);
    const asClient = await request(app)
      .get("/api/v1/me/client-access-requests")
      .set("Authorization", `Bearer ${seeded.filialSul.accessToken}`);
    expect(asClient.status).toBe(403);

    const asOwner = await request(app)
      .get("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${seeded.agentOwner.accessToken}`);
    expect(asOwner.status).toBe(403);
  });
});
