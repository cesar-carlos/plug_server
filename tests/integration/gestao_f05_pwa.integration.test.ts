import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import { getTestRepositoryAccess } from "../../src/shared/di/container";
import { registerOwnerAndClientSession } from "./helpers/client_sessions";
import { seedAgent } from "./helpers/seed_agent";

const app = createApp();

describe("F05 hub PWA HTTP (H067 H068; H069/H070 Prisma skipped)", () => {
  it("H067 issues a 24h local-read grant for approved agents and rejects it as Bearer", async () => {
    const session = await registerOwnerAndClientSession(app);
    const agent = await seedAgent({ name: "F05 grant", cnpjCpf: `f05-${Date.now()}` });
    const repositories = getTestRepositoryAccess();
    await repositories.clientAgentAccess.addAccess(session.client.clientId, agent.agentId);

    const issued = await request(app)
      .post("/api/v1/client/me/pwa/offline-authorization")
      .set("Authorization", `Bearer ${session.client.accessToken}`)
      .send({ agentIds: [agent.agentId] });
    expect(issued.status).toBe(200);
    expect(issued.headers["cache-control"]).toBe("no-store");
    expect(issued.body.data.version).toBe(1);
    expect(issued.body.data.userId).toBe(session.client.clientId);
    expect(issued.body.data.agentIds).toEqual([agent.agentId]);
    expect(Date.parse(issued.body.data.expiresAt) - Date.parse(issued.body.data.issuedAt)).toBe(
      86_400_000,
    );

    const asCredential = await request(app)
      .get("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${JSON.stringify(issued.body.data)}`);
    expect(asCredential.status).toBe(401);

    await repositories.clientAgentAccess.removeAccess(session.client.clientId, agent.agentId);
    expect(
      (
        await request(app)
          .post("/api/v1/client/me/pwa/offline-authorization")
          .set("Authorization", `Bearer ${session.client.accessToken}`)
          .send({ agentIds: [agent.agentId] })
      ).status,
    ).toBe(403);
  });

  it("H067 validates 1–100 unique IDs and ignores caller-supplied identity", async () => {
    const session = await registerOwnerAndClientSession(app);
    const header = { Authorization: `Bearer ${session.client.accessToken}` };
    expect(
      (
        await request(app).post("/api/v1/client/me/pwa/offline-authorization").set(header).send({
          agentIds: [],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post("/api/v1/client/me/pwa/offline-authorization")
          .set(header)
          .send({ agentIds: [randomUUID(), randomUUID()], userId: "other" })
      ).status,
    ).toBe(400);
    const tooMany = Array.from({ length: 101 }, () => randomUUID());
    expect(
      (
        await request(app)
          .post("/api/v1/client/me/pwa/offline-authorization")
          .set(header)
          .send({ agentIds: tooMany })
      ).status,
    ).toBe(400);
  });

  it("H068 returns public availability only", async () => {
    const session = await registerOwnerAndClientSession(app);
    const response = await request(app)
      .get("/api/v1/client/me/pwa/push-key")
      .set("Authorization", `Bearer ${session.client.accessToken}`);
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(Object.keys(response.body.data).sort()).toEqual(["enabled", "publicKey"]);
    expect(JSON.stringify(response.body)).not.toMatch(/private/i);
    expect(typeof response.body.data.enabled).toBe("boolean");
  });

  it("rejects anonymous H067/H068/H069/H070", async () => {
    const installationId = randomUUID();
    expect(
      (await request(app).post("/api/v1/client/me/pwa/offline-authorization").send({})).status,
    ).toBe(401);
    expect((await request(app).get("/api/v1/client/me/pwa/push-key")).status).toBe(401);
    expect(
      (await request(app).put(`/api/v1/client/me/pwa/subscriptions/${installationId}`).send({}))
        .status,
    ).toBe(401);
    expect(
      (await request(app).delete(`/api/v1/client/me/pwa/subscriptions/${installationId}`)).status,
    ).toBe(401);
  });

  it.skip("H069/H070 against Prisma production store", () => {
    expect.fail("PUT/DELETE reais usam Prisma; skip honesto neste recorte. Ver PWA_DATABASE_TEST.");
  });

  it.skip("Real Web Push provider delivery", () => {
    expect.fail("Simulação do provedor identificada; entrega real não é pass.");
  });
});
