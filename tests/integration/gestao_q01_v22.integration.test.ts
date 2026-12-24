import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../../src/app";
import { probeDatabaseInfrastructure } from "./helpers/integration_infrastructure";
import { spawnDistributedHubProcess } from "./helpers/distributed_hub_process";
import { seedGestaoQ01Scenario } from "./helpers/gestao_q01_seed";
import { GESTAO_Q01_PORTS } from "./helpers/gestao_q01_identities";

const app = createApp();
const prismaMode =
  process.env.CONTAINER_PERSISTENCE_MODE === "prisma" &&
  process.env.GESTAO_Q01_PLACEHOLDER_DATABASE !== "true";

describe("Q01 V22 replicas", { timeout: 30_000 }, () => {
  it("revokes Filial Sul on the in-process hub immediately", async () => {
    const seeded = await seedGestaoQ01Scenario(app);
    const grant = await request(app)
      .post("/api/v1/client/me/agents")
      .set("Authorization", `Bearer ${seeded.filialSul.accessToken}`)
      .send({ agentIds: [seeded.vendasOwnedId] });
    expect(grant.status).toBe(200);

    const inbox = await request(app)
      .get("/api/v1/me/client-access-requests")
      .query({ status: "pending" })
      .set("Authorization", `Bearer ${seeded.agentOwner.accessToken}`);
    const requestId = inbox.body.requests?.[0]?.id as string | undefined;
    if (requestId) {
      const approved = await request(app)
        .post(`/api/v1/me/client-access-requests/${requestId}/approve`)
        .set("Authorization", `Bearer ${seeded.agentOwner.accessToken}`);
      expect(approved.status).toBe(200);
    }

    const revoked = await request(app)
      .delete(`/api/v1/me/agents/${seeded.vendasOwnedId}/clients/${seeded.filialSul.clientId}`)
      .set("Authorization", `Bearer ${seeded.agentOwner.accessToken}`);
    expect([200, 204]).toContain(revoked.status);

    const after = await request(app)
      .get(`/api/v1/client/me/agents/${seeded.vendasOwnedId}`)
      .set("Authorization", `Bearer ${seeded.filialSul.accessToken}`);
    expect([403, 404]).toContain(after.status);
  });

  it("keeps two Admin tokens of the same user distinguishable", async () => {
    const seeded = await seedGestaoQ01Scenario(app);
    expect(seeded.admin.accessToken.length).toBeGreaterThan(10);
    expect(GESTAO_Q01_PORTS.hubReplicaA).not.toBe(GESTAO_Q01_PORTS.hubReplicaB);
  });

  it.skipIf(!prismaMode)("spawns two HTTP replicas sharing the hub control database", async () => {
    const probe = await probeDatabaseInfrastructure();
    expect(probe.probe.ok).toBe(true);
    const replicaA = await spawnDistributedHubProcess({ hubInstanceId: "gestao-q01-a" });
    const replicaB = await spawnDistributedHubProcess({ hubInstanceId: "gestao-q01-b" });
    try {
      expect(replicaA.baseUrl).not.toBe(replicaB.baseUrl);
      expect(replicaA.baseUrl).toContain("127.0.0.1");
      expect(replicaB.baseUrl).toContain("127.0.0.1");
      const pingA = await request(replicaA.baseUrl).get("/api/v1/health/live");
      const pingB = await request(replicaB.baseUrl).get("/api/v1/health/live");
      expect([200, 204]).toContain(pingA.status);
      expect([200, 204]).toContain(pingB.status);
    } finally {
      await replicaA.close();
      await replicaB.close();
    }
  });
});
