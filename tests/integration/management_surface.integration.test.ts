import { randomUUID } from "node:crypto";
import request from "supertest";
import { beforeAll, describe, it, expect, vi } from "vitest";
import type { Express } from "express";
import { managementOrigins } from "../../src/shared/config/management_origins";

let app: Express;
beforeAll(async () => {
  vi.resetModules();
  process.env.CLIENT_AGENT_ACCESS_REQUEST_EMAIL_DEBOUNCE_MS = "10000";
  process.env.MCP_MANAGEMENT_ENABLED = "true";
  process.env.MCP_MANAGEMENT_ORIGINS = "https://mcp.fixture.test,https://other.fixture.test";
  const { registerHttpRateLimits } =
    await import("../../src/presentation/http/middlewares/rate_limit.middleware");
  registerHttpRateLimits();
  const { createApp } = await import("../../src/app");
  app = createApp();
});
const origin = "https://mcp.fixture.test";

describe("H03 authenticated grants and restricted projections", () => {
  it("excludes public approval tokens from development access logs", async () => {
    const write = vi.spyOn(process.stdout, "write");
    const secret = randomUUID();
    try {
      await request(app).get("/api/v1/client-access/review").query({ token: secret });
      const output = write.mock.calls.map((call) => String(call[0])).join("");
      expect(output).toContain("/api/v1/client-access/review");
      expect(output).not.toContain(secret);
    } finally {
      write.mockRestore();
    }
  });
  it("requires explicit activation and canonical HTTPS origins", () => {
    expect(managementOrigins(false, origin).size).toBe(0);
    for (const value of [
      "",
      "http://mcp.test",
      "https://*.test",
      "https://mcp.test/path",
      "https://name@mcp.test",
      "https://mcp.test:443",
      "https://mcp.test/",
    ])
      expect(() => managementOrigins(true, value)).toThrow();
  });
  it("isolates owner clients and links, checks explicit permissions and rejects stale writes", async () => {
    const { registerOwnerAndClientSession } = await import("./helpers/client_sessions");
    const { seedAgent, seedAgentBinding } = await import("./helpers/seed_agent");
    const { getTestRepositoryAccess } = await import("../../src/shared/di/container");
    const { client, owner } = await registerOwnerAndClientSession(app);
    const other = await registerOwnerAndClientSession(app);
    const { agentId } = await seedAgent({ name: "Owner projection", cnpjCpf: randomUUID() });
    await seedAgentBinding(owner.userId, agentId);
    const session = { Authorization: "Bearer " + owner.accessToken, "X-MCP-Origin": origin };
    const issue = async (actions: string[]): Promise<Record<string, string>> => {
      const { body } = await request(app)
        .post("/api/v1/auth/management-grants")
        .set(session)
        .send({
          attemptId: randomUUID(),
          profile: "owner",
          personaId: null,
          agentIds: [agentId],
          actions,
          bindingRevision: 1,
          expiresAt: new Date(Date.now() + 120000).toISOString(),
        })
        .expect(201);
      return {
        "X-MCP-Origin": origin,
        "X-MCP-Agent-Ids": agentId,
        Authorization: "Bearer " + body.proof,
        "X-MCP-Grant-Id": body.grantId,
      };
    };
    const legacy = await issue(["consultar"]);
    const base = "/api/v1/management/owner-clients";
    await request(app).get(base).query({ kind: "clients" }).set(legacy).expect(403);
    const headers = await issue(["consultar", "consultar_clientes"]);
    const page = await request(app).get(base).query({ kind: "clients" }).set(headers).expect(200);
    const { clientId } = client;
    expect(page.body).toEqual({
      items: [{ clientId, status: "active", version: expect.stringMatching(/^\d+\.\d+$/) }],
      offset: 0,
      limit: 25,
    });
    await request(app)
      .get(base)
      .query({ kind: "client", clientId: other.client.clientId })
      .set(headers)
      .expect(404);
    await request(app).get(base).query({ kind: "links", agentId }).set(headers).expect(403);
    const links = await issue(["consultar", "consultar_vinculos"]);
    await request(app).get(base).query({ kind: "clients" }).set(links).expect(403);
    await request(app)
      .get(base)
      .query({ kind: "links", agentId: randomUUID() })
      .set(links)
      .expect(403);
    const repo = getTestRepositoryAccess().clientAgentAccess;
    const approvedAt = new Date();
    await repo.addAccess(clientId, agentId, approvedAt);
    const link = await request(app)
      .get(base)
      .query({ kind: "link", clientId, agentId })
      .set(links)
      .expect(200);
    expect(link.body.items).toEqual([
      { clientId, agentId, status: "active", version: approvedAt.toISOString() },
    ]);
    const expected = "X-MCP-Expected-Version";
    const revoke = (version: string): request.Test =>
      request(app)
        .delete("/api/v1/me/agents/" + agentId + "/clients/" + clientId)
        .set(session)
        .set(expected, version);
    await revoke(new Date(0).toISOString()).expect(409);
    expect(await repo.hasAccess(clientId, agentId)).toBe(true);
    await revoke(approvedAt.toISOString()).expect(200);
    const block = (version: string): request.Test =>
      request(app)
        .patch("/api/v1/me/clients/" + clientId + "/status")
        .set(session)
        .set(expected, version)
        .send({ status: "blocked" });
    await block("1.0").expect(409);
    await block(page.body.items[0].version).expect(200);
    await block(page.body.items[0].version).expect(409);
  });
  it("limits the administrator to selected agents and stops on loss of role", async () => {
    const { getTestRepositoryAccess } = await import("../../src/shared/di/container");
    const { User } = await import("../../src/domain/entities/user.entity");
    const { seedAdminUser, seedAgent } = await import("./helpers/seed_agent");
    const email = `admin-${randomUUID()}@test.com`;
    const admin = await seedAdminUser(app, { email, password: "Control1234" });
    const users = getTestRepositoryAccess().user;
    const actor = await users.findByEmail(email);
    if (!actor) throw new Error("Admin fixture missing");
    const agent = await seedAgent({ name: "A", cnpjCpf: randomUUID() });
    const second = await seedAgent({ name: "B", cnpjCpf: randomUUID() });
    const other = await seedAgent({ name: "C", cnpjCpf: randomUUID() });
    const path = "/api/v1/auth/management-grants";
    const headers = { "X-MCP-Origin": origin, Authorization: "Bearer " + admin.accessToken };
    const issue = await request(app)
      .post(path)
      .set(headers)
      .send({
        attemptId: randomUUID(),
        profile: "admin",
        personaId: null,
        agentIds: [agent.agentId, second.agentId],
        actions: ["consultar"],
        bindingRevision: 1,
        expiresAt: new Date(Date.now() + 120000).toISOString(),
      });
    expect(issue.status).toBe(201);
    const { proof, grantId } = issue.body as { proof: string; grantId: string };
    const delegated = {
      "X-MCP-Origin": origin,
      Authorization: "Bearer " + proof,
      "X-MCP-Grant-Id": grantId,
    };
    const agents = "/api/v1/management/agents";
    const both = [agent, second].sort((a, b) => a.agentId.localeCompare(b.agentId));
    expect((await request(app).get(agents).set(delegated)).body.items).toEqual(
      both.map(({ agentId, name }) => ({ agentId, name })),
    );
    const last = both[1]!;
    const filtered = await request(app)
      .get(agents + "?limit=1")
      .set(delegated)
      .set("X-MCP-Agent-Ids", last.agentId)
      .expect(200);
    expect(filtered.body).toMatchObject({
      total: 1,
      items: [{ agentId: last.agentId, name: last.name }],
    });
    for (const resource of [agents, "/api/v1/management/access-requests"]) {
      for (const ids of [
        "",
        last.agentId + "," + other.agentId,
        last.agentId + "," + last.agentId,
        "*",
      ]) {
        await request(app).get(resource).set(delegated).set("X-MCP-Agent-Ids", ids).expect(403);
      }
    }
    const global = "/api/v1/management/admin";
    const review = "/api/v1/management/admin-review";
    expect(
      (
        await request(app)
          .get(global)
          .query({ kind: "catalog" })
          .set(delegated)
          .set("X-MCP-Agent-Ids", agent.agentId)
          .expect(200)
      ).body,
    ).toEqual({ items: [{ agentId: agent.agentId, name: agent.name, status: "active" }] });
    await request(app)
      .get(global)
      .query({ kind: "agent", agentId: other.agentId })
      .set(delegated)
      .set("X-MCP-Agent-Ids", other.agentId)
      .expect(403);
    await request(app).get(global).query({ kind: "metrics" }).set(delegated).expect(200);
    await request(app)
      .get(review)
      .query({ kind: "agent", agentId: other.agentId })
      .set(delegated)
      .expect(401);
    const impact = await request(app)
      .get(review)
      .query({ kind: "agent", agentId: other.agentId })
      .set(headers)
      .expect(200);
    expect(impact.body).toMatchObject({ links: 0, agentId: other.agentId });
    expect(impact.body).not.toHaveProperty("document");
    await request(app)
      .get(review)
      .query({ kind: "user", userId: actor.id })
      .set(headers)
      .expect(403);
    await users.save(User.copy(actor, { role: "user" }));
    await request(app).get(global).query({ kind: "metrics" }).set(delegated).expect(403);
    expect((await request(app).get(agents).set(delegated)).status).toBe(403);
  });
  it("binds each delegated transition to one Client, target, state and attempt", async () => {
    const { getTestRepositoryAccess } = await import("../../src/shared/di/container");
    const { registerOwnerAndClientSession } = await import("./helpers/client_sessions");
    const { seedAgent, seedAgentBinding } = await import("./helpers/seed_agent");
    const { ClientAgentAccessRequest } =
      await import("../../src/domain/entities/client_agent_access_request.entity");
    const { client, owner } = await registerOwnerAndClientSession(app);
    const { agentId } = await seedAgent({ name: "Selected", cnpjCpf: randomUUID() });
    const other = await seedAgent({ name: "New", cnpjCpf: randomUUID() });
    await seedAgentBinding(owner.userId, agentId);
    await seedAgentBinding(owner.userId, other.agentId);
    const personaId = randomUUID();
    const session = { "X-MCP-Origin": origin, Authorization: "Bearer " + client.accessToken };
    const grants = "/api/v1/client-auth/management-grants";
    const issue = await request(app)
      .post(grants)
      .set(session)
      .send({
        attemptId: randomUUID(),
        personaId,
        profile: "client",
        agentIds: [agentId],
        actions: ["primeiro_pedido_selecionados", "primeiro_pedido_novo_id", "reenviar", "reabrir"],
        bindingRevision: 1,
        expiresAt: new Date(Date.now() + 120000).toISOString(),
      });
    expect(issue.status).toBe(201);
    const headers = {
      "X-MCP-Origin": origin,
      "X-MCP-Grant-Id": issue.body.grantId,
      "X-MCP-Persona-Id": personaId,
      Authorization: "Bearer " + issue.body.proof,
    };
    const post = (body: object): request.Test =>
      request(app).post("/api/v1/management/access-requests").set(headers).send(body);
    const first = { attemptId: randomUUID(), agentId, action: "primeiro_pedido_selecionados" };
    const fresh = {
      attemptId: randomUUID(),
      agentId: other.agentId,
      action: "primeiro_pedido_novo_id",
    };
    expect((await post({ ...first, agentId: other.agentId })).status).toBe(403);
    expect((await post({ ...fresh, agentId })).status).toBe(403);
    expect((await post({ ...first, action: "decidir" })).status).toBe(400);
    const replies = await Promise.all([post(first), post(first)]);
    expect(replies.map((r) => r.body.estado).sort()).toEqual(["lost_response", "pending"]);
    expect((await post({ ...fresh, attemptId: first.attemptId })).status).toBe(409);
    expect((await post({ ...first, attemptId: randomUUID() })).status).toBe(409);
    const own = (attemptId: string, id: string = other.agentId): request.Test =>
      request(app)
        .get("/api/v1/management/access-requests?limit=1")
        .set(headers)
        .set("X-MCP-Attempt-Id", attemptId)
        .set("X-MCP-Agent-Ids", id);
    expect((await own(fresh.attemptId)).status).toBe(403);
    expect((await post(fresh)).body.estado).toBe("pending");
    const ownStatus = await own(fresh.attemptId);
    expect(ownStatus.status).toBe(200);
    expect(ownStatus.body.items).toEqual([
      { requestId: expect.any(String), agentId: other.agentId, estado: "pending" },
    ]);
    expect((await own(first.attemptId)).status).toBe(403);
    expect((await own(fresh.attemptId, agentId)).status).toBe(403);
    const duplicate = { ...fresh, attemptId: randomUUID() };
    expect((await post(duplicate)).status).toBe(409);
    expect((await own(duplicate.attemptId)).status).toBe(403);
    const repo = getTestRepositoryAccess().clientAgentAccessRequest;
    const read = async (): Promise<InstanceType<typeof ClientAgentAccessRequest>> =>
      (await repo.findByClientAndAgent(client.clientId, agentId))!;
    const pending = await read();
    const resend = {
      agentId,
      action: "reenviar",
      requestId: pending.id,
      expectedRevision: pending.revision,
    };
    expect((await post({ ...resend, attemptId: randomUUID(), action: "reabrir" })).status).toBe(
      409,
    );
    expect((await post({ ...resend, attemptId: randomUUID() })).body.estado).toBe("debounced");
    await repo.save(
      new ClientAgentAccessRequest({ ...pending, requestedAt: new Date(Date.now() - 15000) }),
    );
    expect((await post({ ...resend, attemptId: randomUUID() })).body.estado).toBe("pending");
    expect((await post({ ...resend, attemptId: randomUUID() })).status).toBe(409);
    const decision = "/api/v1/me/client-access-requests/" + pending.id + "/reject";
    expect((await request(app).post(decision).set(headers).send({})).status).toBe(401);
    expect(
      (
        await request(app)
          .post(decision)
          .set("Authorization", "Bearer " + owner.accessToken)
          .send({ reason: "No" })
      ).status,
    ).toBe(200);
    const rejected = await read();
    expect(
      (
        await post({
          ...resend,
          attemptId: randomUUID(),
          action: "reabrir",
          expectedRevision: rejected.revision,
        })
      ).body.estado,
    ).toBe("pending");
    expect((await read()).roundId).not.toBe(pending.roundId);
    expect(
      await getTestRepositoryAccess().clientAgentAccess.hasAccess(client.clientId, agentId),
    ).toBe(false);
    expect(
      (
        await request(app)
          .delete(grants + "/" + issue.body.grantId)
          .set(session)
      ).status,
    ).toBe(204);
    expect((await post(first)).status).toBe(403);
    expect((await own(fresh.attemptId)).status).toBe(403);
  });
  it.each(["owner", "client"] as const)(
    "isolates %s grants, data and attempts",
    async (profile) => {
      const { getTestRepositoryAccess } = await import("../../src/shared/di/container");
      const repositories = getTestRepositoryAccess();
      const { registerOwnerAndClientSession } = await import("./helpers/client_sessions");
      const { seedAgent, seedAgentBinding } = await import("./helpers/seed_agent");
      const { owner, client } = await registerOwnerAndClientSession(app);
      const agent = await seedAgent({ name: "Visible", cnpjCpf: randomUUID() });
      const hidden = await seedAgent({ name: "Hidden", cnpjCpf: randomUUID() });
      await seedAgentBinding(owner.userId, agent.agentId);
      await seedAgentBinding(owner.userId, hidden.agentId);
      const requested = await request(app)
        .post("/api/v1/client/me/agents")
        .set("Authorization", "Bearer " + client.accessToken)
        .send({ agentIds: [agent.agentId, hidden.agentId] });
      expect(requested.status).toBe(200);
      const path =
        profile === "client"
          ? "/api/v1/client-auth/management-grants"
          : "/api/v1/auth/management-grants";
      const session = {
        "X-MCP-Origin": origin,
        Authorization: "Bearer " + (profile === "client" ? client : owner).accessToken,
      };
      const personaId = profile === "client" ? randomUUID() : null;
      const body = {
        attemptId: randomUUID(),
        personaId,
        profile,
        agentIds: [agent.agentId],
        actions: ["consultar"],
        bindingRevision: 1,
        expiresAt: new Date(Date.now() + 120000).toISOString(),
      };
      expect(
        (
          await request(app)
            .post(path)
            .set(session)
            .set("X-MCP-Origin", origin + ".evil")
            .send(body)
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .post(path)
            .set(session)
            .send({ ...body, actions: ["decidir"] })
        ).status,
      ).toBe(400);
      expect(
        (
          await request(app)
            .post(path)
            .set(session)
            .set("Origin", "https://other.fixture.test")
            .send(body)
        ).status,
      ).toBe(403);
      if (profile === "owner") {
        expect(
          (
            await request(app)
              .post(path)
              .set(session)
              .send({ ...body, profile: "admin" })
          ).status,
        ).toBe(403);
      }
      const issued = await request(app).post(path).set(session).send(body);
      expect(issued.status).toBe(201);
      expect(issued.headers["cache-control"]).toContain("no-store");
      const { proof, grantId } = issued.body as { proof: string; grantId: string };
      expect(proof).toMatch(/^mgv1_/);
      const replay = await request(app).post(path).set(session).send(body);
      expect(replay.status).toBe(200);
      expect(replay.body.proof).toBe("");
      const list = await request(app).get(path).set(session);
      expect(list.body.items).toHaveLength(1);
      expect(list.text).not.toContain(proof);
      const delegated = {
        "X-MCP-Origin": origin,
        Authorization: "Bearer " + proof,
        "X-MCP-Grant-Id": grantId,
        ...(personaId ? { "X-MCP-Persona-Id": personaId } : {}),
      };
      const other = await registerOwnerAndClientSession(app);
      const stranger = {
        ...session,
        Authorization: "Bearer " + (profile === "client" ? other.client : other.owner).accessToken,
      };
      expect(
        (
          await request(app)
            .delete(path + "/" + grantId)
            .set(stranger)
        ).status,
      ).toBe(404);
      expect((await request(app).get(path).set(stranger)).body.items).toEqual([]);
      expect([401, 403]).toContain(
        (await request(app).post(path).set(delegated).send(body)).status,
      );
      expect([401, 403]).toContain(
        (
          await request(app)
            .delete(path + "/" + grantId)
            .set(delegated)
        ).status,
      );
      const requests = "/api/v1/management/access-requests";
      const agents = "/api/v1/management/agents";
      expect((await request(app).get(agents).set(session)).status).toBe(401);
      const inbox = await request(app).get(requests).set(delegated);
      expect(inbox.status).toBe(200);
      expect(inbox.body.total).toBe(1);
      expect(inbox.body.items[0].agentId).toBe(agent.agentId);
      expect(inbox.text).not.toContain(proof);
      const reviewId = String(inbox.body.items[0].requestId);
      const approvedBinding = (
        id: string = reviewId,
        target: string = agent.agentId,
      ): request.Test =>
        request(app)
          .get(requests)
          .query({ limit: 1 })
          .set(delegated)
          .set("X-MCP-Approved-Request", id)
          .set("X-MCP-Agent-Ids", target);
      await approvedBinding().expect(403);
      await request(app)
        .get(requests)
        .set(delegated)
        .set("X-MCP-Review-Request", reviewId)
        .expect(403);
      if (profile === "owner") {
        const allowed = await request(app)
          .post(path)
          .set(session)
          .send({
            ...body,
            attemptId: randomUUID(),
            actions: ["consultar", "preparar_decisao"],
          })
          .expect(201);
        const ticket = allowed.body as { proof: string; grantId: string };
        const reviewHeaders = {
          ...delegated,
          Authorization: "Bearer " + ticket.proof,
          "X-MCP-Grant-Id": ticket.grantId,
        };
        const review = await request(app)
          .get(requests)
          .set(reviewHeaders)
          .set("X-MCP-Review-Request", reviewId)
          .expect(200);
        expect(review.body.items).toEqual([
          expect.objectContaining({ requestId: reviewId, reviewAllowed: true, estado: "pending" }),
        ]);
        await request(app)
          .get(requests)
          .set(reviewHeaders)
          .set("X-MCP-Review-Request", "bad")
          .expect(403);
        const absent = await request(app)
          .get(requests)
          .set(reviewHeaders)
          .set("X-MCP-Review-Request", randomUUID())
          .expect(200);
        expect(absent.body.items).toEqual([]);
      }
      const decision = await request(app)
        .post(`/api/v1/me/client-access-requests/${inbox.body.items[0].requestId}/approve`)
        .set(delegated)
        .send({});
      expect([401, 403]).toContain(decision.status);
      const approved = await request(app)
        .post(`/api/v1/me/client-access-requests/${inbox.body.items[0].requestId}/approve`)
        .set("Authorization", "Bearer " + owner.accessToken)
        .send({});
      expect(approved.status).toBe(200);
      if (profile === "client") {
        const bound = await approvedBinding().expect(200);
        expect(bound.body.items).toEqual([
          {
            requestId: reviewId,
            agentId: agent.agentId,
            clientId: client.clientId,
            roundId: expect.any(String),
            revision: expect.any(Number),
            estado: "approved",
            approvedActive: true,
          },
        ]);
        await approvedBinding(randomUUID()).expect(403);
        await approvedBinding(reviewId, hidden.agentId).expect(403);
        await approvedBinding().set("X-MCP-Attempt-Id", randomUUID()).expect(403);
        await approvedBinding().set("X-MCP-Review-Request", reviewId).expect(403);
      } else await approvedBinding().expect(403);
      expect((await request(app).get(agents).set(delegated).query({ limit: 101 })).status).toBe(
        400,
      );
      expect(
        (await request(app).get(agents).set(delegated).query({ clientId: other.client.clientId }))
          .status,
      ).toBe(400);
      const page = await request(app).get(agents).set(delegated);
      expect(page.status).toBe(200);
      expect(page.body.items).toEqual([{ agentId: agent.agentId, name: agent.name }]);
      expect(
        (
          await request(app)
            .get(agents)
            .set(delegated)
            .set("X-MCP-Origin", "https://other.fixture.test")
        ).status,
      ).toBe(403);
      expect(
        (await request(app).get(agents).set(delegated).set("X-MCP-Grant-Id", randomUUID())).status,
      ).toBe(403);
      expect(
        (await request(app).get(agents).set(delegated).set("X-MCP-Persona-Id", randomUUID()))
          .status,
      ).toBe(403);
      expect(
        (await request(app).get(agents).set(delegated).query({ offset: 1, limit: 1 })).body,
      ).toEqual({ items: [], total: 1, offset: 1, limit: 1 });
      if (profile === "client") {
        await repositories.clientAgentAccess.removeAccess(client.clientId, agent.agentId);
        await approvedBinding().expect(403);
        expect((await request(app).get(agents).set(delegated)).body.items).toEqual([]);
      }
      expect(
        (
          await request(app)
            .delete(path + "/" + grantId)
            .set(session)
            .set("X-MCP-Origin", "https://other.fixture.test")
        ).status,
      ).toBe(404);
      expect(
        (
          await request(app)
            .delete(path + "/" + grantId)
            .set(session)
        ).status,
      ).toBe(204);
      expect((await request(app).get(agents).set(delegated)).status).toBe(403);
      expect(await repositories.clientAgentAccess.hasAccess(client.clientId, agent.agentId)).toBe(
        profile === "owner",
      );
    },
  );
});
