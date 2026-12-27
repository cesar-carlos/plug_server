import request from "supertest";
import { describe, expect, it } from "vitest";

import { probeDatabaseInfrastructure } from "./helpers/integration_infrastructure";
import { spawnDistributedHubProcess } from "./helpers/distributed_hub_process";
import { registerOwnerSession } from "./helpers/client_sessions";
const prismaMode =
  process.env.CONTAINER_PERSISTENCE_MODE === "prisma" &&
  process.env.GESTAO_Q01_PLACEHOLDER_DATABASE !== "true";

describe("Q01 V22 replicas", { timeout: 30_000 }, () => {
  it.skipIf(!prismaMode)("spawns two HTTP replicas sharing the hub control database", async () => {
    const probe = await probeDatabaseInfrastructure();
    expect(probe.probe.ok).toBe(true);
    const replicaA = await spawnDistributedHubProcess({ hubInstanceId: "gestao-q01-a" });
    let replicaB;
    try {
      replicaB = await spawnDistributedHubProcess({ hubInstanceId: "gestao-q01-b" });
      expect(replicaA.baseUrl).not.toBe(replicaB.baseUrl);
      expect(replicaA.baseUrl).toContain("127.0.0.1");
      expect(replicaB.baseUrl).toContain("127.0.0.1");
      const pingA = await request(replicaA.baseUrl).get("/api/v1/health/live");
      const pingB = await request(replicaB.baseUrl).get("/api/v1/health/live");
      expect([200, 204]).toContain(pingA.status);
      expect([200, 204]).toContain(pingB.status);
      const owner = await registerOwnerSession(replicaA.baseUrl);
      const login = await request(replicaB.baseUrl)
        .post("/api/v1/auth/login")
        .send({ email: owner.email, password: owner.password })
        .expect(200);
      expect(login.body.user.id).toBe(owner.userId);
    } finally {
      await Promise.all([replicaA.close(), replicaB?.close()]);
    }
  });
});
