import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app";
import { resetGestaoF09BlockOrigins } from "../../src/application/services/gestao_f09_status_origin";
import { Client } from "../../src/domain/entities/client.entity";
import { User } from "../../src/domain/entities/user.entity";
import { getTestRepositoryAccess } from "../../src/shared/di/container";
import { approveRegistrationByToken } from "./helpers/approve_registration";
import { seedAdminUser, seedAgent, seedAgentBinding } from "./helpers/seed_agent";

const app = createApp();
const repositories = getTestRepositoryAccess();

afterEach(() => {
  resetGestaoF09BlockOrigins();
});

describe("F09 hub HTTP (H025 H026 H027 H073)", () => {
  it("H025 GET /users/:userId/agents uses identity, not last login", async () => {
    const admin = await seedAdminUser(app, {
      email: `f09-admin-${Date.now()}@test.com`,
      password: "Admin1234",
    });
    const ownerEmail = `f09-owner-${Date.now()}@test.com`;
    const ownerReg = await request(app)
      .post("/api/v1/auth/register")
      .send({ email: ownerEmail, password: "User1234" });
    await approveRegistrationByToken(app, ownerReg.body.approvalToken as string);
    const ownerId = ownerReg.body.user.id as string;
    const otherEmail = `f09-other-${Date.now()}@test.com`;
    const otherReg = await request(app)
      .post("/api/v1/auth/register")
      .send({ email: otherEmail, password: "User1234" });
    await approveRegistrationByToken(app, otherReg.body.approvalToken as string);
    const otherId = otherReg.body.user.id as string;
    const owned = await seedAgent({
      name: `F09 Owned ${Date.now()}`,
      cnpjCpf: `1${Date.now()}`,
    });
    const logged = await seedAgent({
      name: `F09 Login ${Date.now()}`,
      cnpjCpf: `2${Date.now()}`,
    });
    await seedAgentBinding(ownerId, owned.agentId);
    await seedAgentBinding(otherId, logged.agentId);
    await repositories.agent.update(owned.update({ lastLoginUserId: otherId }));
    await repositories.agent.update(logged.update({ lastLoginUserId: ownerId }));

    const listed = await request(app)
      .get(`/api/v1/users/${ownerId}/agents`)
      .set("Authorization", `Bearer ${admin.accessToken}`);
    expect(listed.status).toBe(200);
    const ids = (listed.body.agents as Array<{ agentId: string }>).map((row) => row.agentId);
    expect(ids).toContain(owned.agentId);
    expect(ids).not.toContain(logged.agentId);
  });

  it("H026 DELETE catalog inactivates and preserves bindings", async () => {
    const admin = await seedAdminUser(app, {
      email: `f09-del-${Date.now()}@test.com`,
      password: "Admin1234",
    });
    const ownerEmail = `f09-del-owner-${Date.now()}@test.com`;
    const ownerReg = await request(app)
      .post("/api/v1/auth/register")
      .send({ email: ownerEmail, password: "User1234" });
    await approveRegistrationByToken(app, ownerReg.body.approvalToken as string);
    const ownerId = ownerReg.body.user.id as string;
    const clientId = randomUUID();
    await repositories.client.save(
      Client.create({
        id: clientId,
        userId: ownerId,
        email: clientId + "@example.test",
        name: "Test",
        lastName: "Client",
        status: "active",
        passwordHash: "fixture",
      }),
    );
    const agent = await seedAgent({
      name: `F09 Deact ${Date.now()}`,
      cnpjCpf: `3${Date.now()}`,
    });
    await seedAgentBinding(ownerId, agent.agentId);
    await repositories.clientAgentAccess.addAccess(clientId, agent.agentId);

    await request(app)
      .delete("/api/v1/agents/catalog/" + agent.agentId)
      .set("Authorization", "Bearer " + admin.accessToken)
      .set("X-MCP-Expected-Version", "stale")
      .expect(409);
    const persisted = await repositories.agent.findById(agent.agentId);
    if (!persisted) throw new Error("Missing seeded installation");
    const deleted = await request(app)
      .delete(`/api/v1/agents/catalog/${agent.agentId}`)
      .set("X-MCP-Expected-Version", persisted.updatedAt.toISOString())
      .set("Authorization", `Bearer ${admin.accessToken}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body.agent.status).toBe("inactive");
    expect(await repositories.agentIdentity.hasAccess(ownerId, agent.agentId)).toBe(true);
    expect(await repositories.clientAgentAccess.hasAccess(clientId, agent.agentId)).toBe(true);
  });

  it("H027 refuses pending origin and unknown history on PATCH status", async () => {
    const admin = await seedAdminUser(app, {
      email: `f09-status-${Date.now()}@test.com`,
      password: "Admin1234",
    });
    const pendingEmail = `f09-pending-${Date.now()}@test.com`;
    const pendingReg = await request(app)
      .post("/api/v1/auth/register")
      .send({ email: pendingEmail, password: "User1234" });
    const pendingId = pendingReg.body.user.id as string;

    await request(app)
      .patch("/api/v1/admin/users/" + pendingId + "/status")
      .set("Authorization", "Bearer " + admin.accessToken)
      .set("X-MCP-Expected-Version", "stale")
      .send({ status: "blocked" })
      .expect(409);
    const blocked = await request(app)
      .patch(`/api/v1/admin/users/${pendingId}/status`)
      .set("Authorization", `Bearer ${admin.accessToken}`)
      .send({ status: "blocked" });
    expect(blocked.status).toBe(200);
    const reactivatePending = await request(app)
      .patch(`/api/v1/admin/users/${pendingId}/status`)
      .set("Authorization", `Bearer ${admin.accessToken}`)
      .send({ status: "active" });
    expect(reactivatePending.status).toBe(409);

    const approvedEmail = `f09-approved-${Date.now()}@test.com`;
    const approvedReg = await request(app)
      .post("/api/v1/auth/register")
      .send({ email: approvedEmail, password: "User1234" });
    await approveRegistrationByToken(app, approvedReg.body.approvalToken as string);
    const approvedId = approvedReg.body.user.id as string;
    const user = await repositories.user.findById(approvedId);
    if (!user) {
      throw new Error("approved user missing");
    }
    await repositories.user.save(
      new User({
        id: user.id,
        email: user.email,
        passwordHash: user.passwordHash,
        credentialsUpdatedAt: user.credentialsUpdatedAt,
        role: user.role,
        status: "blocked",
        createdAt: user.createdAt,
      }),
    );
    const unknown = await request(app)
      .patch(`/api/v1/admin/users/${approvedId}/status`)
      .set("Authorization", `Bearer ${admin.accessToken}`)
      .send({ status: "active" });
    expect(unknown.status).toBe(409);
  });

  it("H073 GET /metrics requires current Admin and stays off the data channel", async () => {
    const admin = await seedAdminUser(app, {
      email: `f09-metrics-${Date.now()}@test.com`,
      password: "Admin1234",
    });
    const userEmail = `f09-metrics-user-${Date.now()}@test.com`;
    const userReg = await request(app)
      .post("/api/v1/auth/register")
      .send({ email: userEmail, password: "User1234" });
    await approveRegistrationByToken(app, userReg.body.approvalToken as string);
    const login = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: userEmail, password: "User1234" });

    const ok = await request(app)
      .get("/api/v1/metrics")
      .set("Authorization", `Bearer ${admin.accessToken}`);
    expect(ok.status).toBe(200);
    expect(ok.headers["content-type"]).toMatch(/text\/plain/);

    const denied = await request(app)
      .get("/api/v1/metrics")
      .set("Authorization", `Bearer ${login.body.accessToken as string}`);
    expect(denied.status).toBe(403);
  });

  it.skip("Prisma two replicas are not available in this slice", () => {
    expect.fail("F09 does not assume two Prisma replicas");
  });

  it.skip("Live F04 sockets and H024 recovery are not assumed", () => {
    expect.fail("F04 diagnosis and H024 remain isolated");
  });
});
