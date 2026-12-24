import { randomUUID } from "node:crypto";

import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app";
import { User } from "../../src/domain/entities/user.entity";
import { agentRegistry } from "../../src/presentation/socket/hub/registries/agent_registry";
import { getTestRepositoryAccess } from "../../src/shared/di/container";
import { approveRegistrationByToken } from "./helpers/approve_registration";
import { seedAgent, seedAgentBinding } from "./helpers/seed_agent";

const app = createApp();
const repositories = getTestRepositoryAccess();

const unique = (label: string): string =>
  `${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

const registerOwner = async (
  prefix: string,
): Promise<{ userId: string; token: string; email: string }> => {
  const email = `${unique(prefix)}@test.com`;
  const password = "Owner1234";
  const reg = await request(app).post("/api/v1/auth/register").send({ email, password });
  expect(reg.status).toBe(201);
  await approveRegistrationByToken(app, reg.body.approvalToken as string);
  const login = await request(app).post("/api/v1/auth/login").send({ email, password });
  expect(login.status).toBe(200);
  return { userId: reg.body.user.id as string, token: login.body.accessToken as string, email };
};

const promoteToAdmin = async (userId: string, email: string, password: string): Promise<string> => {
  const current = await repositories.user.findById(userId);
  if (!current) {
    throw new Error("user missing before admin promotion");
  }
  await repositories.user.save(
    new User({
      id: current.id,
      email: current.email,
      passwordHash: current.passwordHash,
      credentialsUpdatedAt: current.credentialsUpdatedAt,
      role: "admin",
      status: "active",
      createdAt: current.createdAt,
      ...(current.celular !== undefined ? { celular: current.celular } : {}),
    }),
  );
  const login = await request(app).post("/api/v1/auth/login").send({ email, password });
  expect(login.status).toBe(200);
  return login.body.accessToken as string;
};

const connectedSocketIds: string[] = [];

afterEach(() => {
  while (connectedSocketIds.length > 0) {
    const socketId = connectedSocketIds.pop();
    if (socketId !== undefined) {
      agentRegistry.removeBySocketId(socketId);
    }
  }
});

const markConnected = (agentId: string, userId: string): void => {
  const socketId = `f03-${agentId}`;
  const result = agentRegistry.upsert({
    agentId,
    socketId,
    userId,
    capabilities: {},
  });
  expect(result.ok).toBe(true);
  connectedSocketIds.push(socketId);
};

describe("F03 catalog H020–H023 (V26)", () => {
  it("H020 GET /me/agents stays personal when the owner is also Admin", async () => {
    const owner = await registerOwner("f03-admin-owner");
    const adminToken = await promoteToAdmin(owner.userId, owner.email, "Owner1234");
    const other = await registerOwner("f03-other-owner");
    const ownAgent = await seedAgent({
      name: `F03 Own ${Date.now()}`,
      cnpjCpf: `f03-own-${Date.now()}`,
    });
    const otherAgent = await seedAgent({
      name: `F03 Other ${Date.now()}`,
      cnpjCpf: `f03-other-${Date.now()}`,
    });
    await seedAgentBinding(owner.userId, ownAgent.agentId);
    await seedAgentBinding(other.userId, otherAgent.agentId);

    const mine = await request(app)
      .get("/api/v1/me/agents")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(mine.status).toBe(200);
    const ids = (mine.body.agents as Array<{ agentId: string }>).map((row) => row.agentId);
    expect(ids).toContain(ownAgent.agentId);
    expect(ids).not.toContain(otherAgent.agentId);
    expect(mine.body.count).toBe(ids.length);
  });

  it("H021 separates personal connected listing from Admin global", async () => {
    const owner = await registerOwner("f03-admin-online");
    const adminToken = await promoteToAdmin(owner.userId, owner.email, "Owner1234");
    const other = await registerOwner("f03-online-other");
    const ownAgent = await seedAgent({
      name: `F03 Online Own ${Date.now()}`,
      cnpjCpf: `f03-on-own-${Date.now()}`,
    });
    const otherAgent = await seedAgent({
      name: `F03 Online Other ${Date.now()}`,
      cnpjCpf: `f03-on-other-${Date.now()}`,
    });
    await seedAgentBinding(owner.userId, ownAgent.agentId);
    await seedAgentBinding(other.userId, otherAgent.agentId);
    markConnected(ownAgent.agentId, owner.userId);
    markConnected(otherAgent.agentId, other.userId);

    const personal = await request(app)
      .get("/api/v1/agents")
      .query({ scope: "personal", page: 1, pageSize: 20 })
      .set("Authorization", `Bearer ${adminToken}`);
    expect(personal.status).toBe(200);
    const personalIds = (personal.body.agents as Array<{ agentId: string }>).map(
      (row) => row.agentId,
    );
    expect(personalIds).toContain(ownAgent.agentId);
    expect(personalIds).not.toContain(otherAgent.agentId);
    expect(personal.body.total).toBe(personalIds.length);
    expect(personal.body._diagnostic).toBeUndefined();

    const global = await request(app)
      .get("/api/v1/agents")
      .query({ scope: "global", page: 1, pageSize: 100 })
      .set("Authorization", `Bearer ${adminToken}`);
    expect(global.status).toBe(200);
    const globalIds = (global.body.agents as Array<{ agentId: string }>).map((row) => row.agentId);
    expect(globalIds).toContain(ownAgent.agentId);
    expect(globalIds).toContain(otherAgent.agentId);
    expect(global.body.total).toBeGreaterThanOrEqual(2);

    const refused = await request(app)
      .get("/api/v1/agents")
      .query({ scope: "global" })
      .set("Authorization", `Bearer ${other.token}`);
    expect(refused.status).toBe(403);
  });

  it("H022 applies scope before search, totals and pagination", async () => {
    const owner = await registerOwner("f03-catalog-owner");
    const other = await registerOwner("f03-catalog-other");
    const stamp = Date.now();
    const ownA = await seedAgent({ name: `F03 Cat ${stamp} A`, cnpjCpf: `f03-cat-a-${stamp}` });
    const ownB = await seedAgent({ name: `F03 Cat ${stamp} B`, cnpjCpf: `f03-cat-b-${stamp}` });
    const foreign = await seedAgent({
      name: `F03 Cat ${stamp} Foreign`,
      cnpjCpf: `f03-cat-f-${stamp}`,
    });
    await seedAgentBinding(owner.userId, ownA.agentId);
    await seedAgentBinding(owner.userId, ownB.agentId);
    await seedAgentBinding(other.userId, foreign.agentId);

    const page = await request(app)
      .get("/api/v1/agents/catalog")
      .query({ search: `F03 Cat ${stamp}`, page: 1, pageSize: 1 })
      .set("Authorization", `Bearer ${owner.token}`);
    expect(page.status).toBe(200);
    expect(page.body.count).toBe(1);
    expect(page.body.total).toBe(2);
    expect(page.body.page).toBe(1);
    const pageIds = (page.body.agents as Array<{ agentId: string }>).map((row) => row.agentId);
    expect(pageIds).not.toContain(foreign.agentId);

    const highPage = await request(app)
      .get("/api/v1/agents/catalog")
      .query({ search: `F03 Cat ${stamp}`, page: 99, pageSize: 1 })
      .set("Authorization", `Bearer ${owner.token}`);
    expect(highPage.status).toBe(200);
    expect(highPage.body.total).toBe(2);
    expect(highPage.body.agents).toEqual([]);

    const nonAdminGlobal = await request(app)
      .get("/api/v1/agents/catalog")
      .query({ scope: "global" })
      .set("Authorization", `Bearer ${owner.token}`);
    expect(nonAdminGlobal.status).toBe(403);
  });

  it("H023 allows inactive linked agents and refuses another owner's id", async () => {
    const owner = await registerOwner("f03-detail-owner");
    const other = await registerOwner("f03-detail-other");
    const inactive = await seedAgent({
      name: `F03 Inactive ${Date.now()}`,
      cnpjCpf: `f03-inact-${Date.now()}`,
      status: "inactive",
    });
    const foreign = await seedAgent({
      name: `F03 Foreign Detail ${Date.now()}`,
      cnpjCpf: `f03-foreign-d-${Date.now()}`,
    });
    await seedAgentBinding(owner.userId, inactive.agentId);
    await seedAgentBinding(other.userId, foreign.agentId);

    const ok = await request(app)
      .get(`/api/v1/agents/catalog/${inactive.agentId}`)
      .set("Authorization", `Bearer ${owner.token}`);
    expect(ok.status).toBe(200);
    expect(ok.body.agent.status).toBe("inactive");
    expect(ok.body.agent.agentId).toBe(inactive.agentId);

    const refused = await request(app)
      .get(`/api/v1/agents/catalog/${foreign.agentId}`)
      .set("Authorization", `Bearer ${owner.token}`);
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).not.toContain(foreign.agentId);

    const missing = await request(app)
      .get(`/api/v1/agents/catalog/${randomUUID()}`)
      .set("Authorization", `Bearer ${owner.token}`);
    expect(missing.status).toBe(403);
  });

  it("lists catalog without recover-installation and without /management/*", async () => {
    const owner = await registerOwner("f03-no-recover");
    const agent = await seedAgent({
      name: `F03 Offline Catalog ${Date.now()}`,
      cnpjCpf: `f03-off-${Date.now()}`,
    });
    await seedAgentBinding(owner.userId, agent.agentId);

    const listed = await request(app)
      .get("/api/v1/agents/catalog")
      .set("Authorization", `Bearer ${owner.token}`);
    expect(listed.status).toBe(200);
    expect(
      (listed.body.agents as Array<{ agentId: string }>).some(
        (row) => row.agentId === agent.agentId,
      ),
    ).toBe(true);

    const connected = await request(app)
      .get("/api/v1/agents")
      .query({ scope: "personal" })
      .set("Authorization", `Bearer ${owner.token}`);
    expect(connected.status).toBe(200);
    const connectedIds = (connected.body.agents as Array<{ agentId: string }>).map(
      (row) => row.agentId,
    );
    expect(connectedIds).not.toContain(agent.agentId);

    const management = await request(app)
      .get("/api/v1/management/agents")
      .set("Authorization", `Bearer ${owner.token}`);
    expect(management.status).toBe(404);
  });

  it.skip("V26 connection observed on another Prisma replica (no two-replica fixture; skip ≠ pass)", () => {
    expect(process.env.GESTAO_F03_PRISMA_REPLICAS).toBe("2");
    expect.fail("two Prisma replicas are not available in this worktree");
  });
});
