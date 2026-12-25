import { registerConsumerSocketControlHandler } from "../../src/application/services/consumer_socket_control_sink";
import type { User } from "@prisma/client";
import { PrismaPendingClientAgentAccessWriter } from "../../src/infrastructure/persistence/prisma_pending_client_agent_access.writer";
import { ClientAgentAccessRequest } from "../../src/domain/entities/client_agent_access_request.entity";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, it, expect } from "vitest";
import { createApp } from "../../src/app";
import { env } from "../../src/shared/config/env";
import { prismaClient as db } from "../../src/infrastructure/database/prisma/client";
import { signAccessToken } from "../../src/shared/utils/jwt";
import { hashRegistrationToken } from "../../src/shared/utils/registration_token_hash";
import { PrismaRegistrationDecisionTxn } from "../../src/infrastructure/persistence/prisma_registration_decision_txn";
import { seedAdminUser } from "./helpers/seed_agent";

const app = createApp();
const url = "/api/v1/admin";
it("rejects anonymous requests to the global account and agent directory", async () => {
  for (const path of [
    "/directory",
    "/agents/" + randomUUID() + "/reactivate",
    "/agents/" + randomUUID() + "/transfer",
    "/registrations/" + randomUUID() + "/decision",
  ]) {
    const response = await (path === "/directory"
      ? request(app).get(url + path)
      : request(app).post(url + path));
    expect(response.status).toBe(401);
    expect(response.body.success).toBe(false);
  }
});
it("rejects unbounded pages, unexpected fields and malformed revision proofs before writes", async () => {
  const admin = await seedAdminUser(app, {
    email: "directory-" + randomUUID() + "@test.com",
    password: "Admin1234",
  });
  const token = "Bearer " + admin.accessToken;
  for (const query of [
    "kind=agents&pageSize=101",
    "kind=users&unknown=1",
    "kind=users&page=0",
    "kind=unknown",
  ]) {
    await request(app)
      .get(url + "/directory?" + query)
      .set("Authorization", token)
      .expect(400);
  }
  await request(app)
    .post(url + "/registrations/" + randomUUID() + "/decision")
    .set("Authorization", token)
    .send({ revision: "bad", decision: "approve" })
    .expect(400);
  if (env.persistenceMode === "memory")
    await request(app)
      .get(url + "/directory?kind=agents")
      .set("Authorization", token)
      .expect(503);
});

const isolated =
  env.nodeEnv === "test" &&
  env.persistenceMode === "prisma" &&
  env.emailSenderMode === "noop" &&
  new URL(env.databaseUrl).hostname === "127.0.0.1" &&
  new URL(env.databaseUrl).pathname === "/admin_directory_test";
describe.runIf(isolated)("Admin directory on a dedicated PostgreSQL database", () => {
  const account = (
    role: "user" | "admin",
    status: "active" | "pending" | "blocked" = "active",
  ): Promise<User> =>
    db.user.create({
      data: {
        email: "dir-" + randomUUID() + "@example.test",
        passwordHash: "fixture",
        role,
        status,
      },
    });
  function bearer(user: Awaited<ReturnType<typeof account>>, agent = false): string {
    return (
      "Bearer " +
      signAccessToken({
        sub: user.id,
        tokenType: "access",
        role: user.role,
        principal_type: "user",
        credentials_version: user.credentialsUpdatedAt.getTime(),
        authority_version: user.authorityVersion,
        ...(agent ? { agent_id: randomUUID() } : {}),
      })
    );
  }
  async function directory(
    auth: string,
    kind: string,
    search: string,
  ): Promise<{ id: string; revision: string; ownerId?: string }> {
    const response = await request(app)
      .get(url + "/directory")
      .query({ kind, search, pageSize: 1 })
      .set("Authorization", auth)
      .expect(200);
    expect(response.body).toMatchObject({
      success: true,
      data: { total: 1, pageSize: 1, page: 1 },
    });
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.text).not.toMatch(
      /installationHash|passwordHash|approvalToken|clientToken|credentialsUpdatedAt/,
    );
    return response.body.data.items[0] as { id: string; revision: string; ownerId?: string };
  }
  it("paginates the filtered queue and refuses a revision from a replaced email before activation", async () => {
    const auth = bearer(await account("admin"));
    const search = randomUUID();
    const ids = [randomUUID(), randomUUID()].sort();
    const commonTime = new Date();
    for (const id of ids) {
      await db.user.create({
        data: {
          id,
          email: search + "-" + id.slice(0, 8) + "@example.test",
          passwordHash: "fixture",
          createdAt: commonTime,
          registrationApprovalToken: {
            create: {
              id: hashRegistrationToken(randomUUID()),
              expiresAt: new Date(Date.now() + 60000),
            },
          },
        },
      });
    }
    let previous = "";
    for (const [index, id] of ids.entries()) {
      const page = index + 1;
      const result = await request(app)
        .get(url + "/directory")
        .query({ kind: "registrations", search, page, pageSize: 1 })
        .set("Authorization", auth)
        .expect(200);
      expect(result.body.data).toMatchObject({
        page,
        total: 2,
        pageSize: 1,
        items: [{ id, status: "pending" }],
      });
      previous = result.body.data.items[0].revision as string;
    }
    const userId = ids[1]!;
    const raw = randomUUID();
    await db.registrationApprovalToken.update({
      where: { userId },
      data: { id: hashRegistrationToken(raw) },
    });
    const approve = (revision: string): request.Test =>
      request(app)
        .post(url + "/registrations/" + userId + "/decision")
        .set("Authorization", auth)
        .send({ revision, decision: "approve" });
    await approve(previous).expect(409);
    const current = await directory(auth, "registrations", userId);
    await approve(current.revision).expect(204);
    expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).status).toBe("active");
    expect((await new PrismaRegistrationDecisionTxn().reject(raw)).status).toBe("not_found");
  });
  it("requires human admin authority and consumes a current pending registration once, including a competing email", async () => {
    const admin = await account("admin");
    const auth = bearer(admin);
    const user = await account("user", "pending");
    const outsider = await account("user");
    for (const credentials of [bearer(outsider), bearer(admin, true)])
      await request(app)
        .get(url + "/directory?kind=users")
        .set("Authorization", credentials)
        .expect(403);
    const raw = randomUUID(),
      token = hashRegistrationToken(raw);
    await db.registrationApprovalToken.create({
      data: { id: token, userId: user.id, expiresAt: new Date(Date.now() + 60000) },
    });
    const seen = await directory(auth, "registrations", user.email);
    expect(seen.id).toBe(user.id);
    expect(seen.revision).not.toBe(token);
    expect(seen.revision).not.toBe((await directory(auth, "users", user.id)).revision);
    const decide = (revision: string): request.Test =>
      request(app)
        .post(url + "/registrations/" + user.id + "/decision")
        .set("Authorization", auth)
        .send({ revision, decision: "reject" });
    await decide("0".repeat(64)).expect(409);
    await decide(seen.revision).expect(204);
    expect((await new PrismaRegistrationDecisionTxn().approve(raw)).status).toBe("not_found");
    await decide(seen.revision).expect(409);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).status).toBe("rejected");
    expect(
      await db.auditEvent.count({
        where: { actorUserId: admin.id, eventType: "user.registration.rejected" },
      }),
    ).toBe(1);
    await db.user.update({
      where: { id: admin.id },
      data: { role: "user", authorityVersion: { increment: 1 } },
    });
    const revoked = await request(app)
      .get(url + "/directory?kind=users")
      .set("Authorization", auth);
    expect([401, 403]).toContain(revoked.status);
  });
  it("does not grant after expiry and allows a single decision against a concurrent email", async () => {
    const auth = bearer(await account("admin"));
    const user = await account("user", "pending");
    const raw = randomUUID();
    await db.registrationApprovalToken.create({
      data: {
        id: hashRegistrationToken(raw),
        userId: user.id,
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    const { revision } = await directory(auth, "registrations", user.email);
    const decide = (): request.Test =>
      request(app)
        .post(url + "/registrations/" + user.id + "/decision")
        .set("Authorization", auth)
        .send({ revision, decision: "approve" });
    await db.registrationApprovalToken.update({
      where: { userId: user.id },
      data: { expiresAt: new Date(0) },
    });
    await decide().expect(409);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).status).toBe("pending");
    await db.registrationApprovalToken.update({
      where: { userId: user.id },
      data: { expiresAt: new Date(Date.now() + 60000) },
    });
    const [decision, mail] = await Promise.all([
      decide(),
      new PrismaRegistrationDecisionTxn().reject(raw),
    ]);
    expect([decision.status, mail.status]).toEqual(
      decision.status === 204 ? [204, "not_found"] : [409, "rejected"],
    );
  });
  it("transfers only an inactive offline agent, retires previous links and installation and requires a fresh reactivation", async () => {
    const admin = await account("admin");
    const auth = bearer(admin);
    const old = await account("user"),
      next = await account("user"),
      blocked = await account("user", "blocked");
    const agentId = randomUUID(),
      originalId = randomUUID();
    await db.agent.create({
      data: { agentId, name: "Sample", status: "active", lastLoginUserId: old.id },
    });
    await db.agentIdentity.create({
      data: {
        agentId,
        userId: old.id,
        installationVersion: 1,
        installationHash: "a".repeat(64),
        installationId: originalId,
      },
    });
    const client = await db.client.create({
      data: {
        email: randomUUID() + "@test.com",
        name: "Test",
        lastName: "Client",
        userId: old.id,
        passwordHash: "fixture",
        status: "active",
      },
    });
    expect((await directory(auth, "clients", client.id)).ownerId).toBe(old.id);
    await db.clientAgentAccess.create({
      data: { agentId, clientId: client.id, clientToken: "private" },
    });
    const pending = await db.clientAgentAccessRequest.create({
      data: { agentId, clientId: client.id, status: "pending" },
    });
    await db.clientAgentAccessApprovalToken.create({
      data: {
        id: randomUUID(),
        requestId: pending.id,
        roundId: pending.roundId,
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    const act = (body: { revision: string; newOwnerId?: string }): request.Test =>
      request(app)
        .post(url + "/agents/" + agentId + (body.newOwnerId ? "/transfer" : "/reactivate"))
        .set("Authorization", auth)
        .send(body);
    const initial = await directory(auth, "agents", agentId);
    await act({ revision: initial.revision, newOwnerId: next.id }).expect(409);
    await db.agent.update({ where: { agentId }, data: { status: "inactive" } });
    const { revision } = await directory(auth, "agents", agentId);
    await act({ revision, newOwnerId: blocked.id }).expect(409);
    await act({ revision, newOwnerId: old.id }).expect(409);
    await db.agentIdentity.update({
      where: { agentId },
      data: { sessionUntil: new Date(Date.now() + 60000) },
    });
    await act({ revision, newOwnerId: next.id }).expect(409);
    await db.agentIdentity.update({ where: { agentId }, data: { sessionUntil: null } });
    const revoked: string[] = [];
    const dispose = registerConsumerSocketControlHandler({
      async revokeClientAccess(event) {
        revoked.push(event.clientId);
      },
      async disconnectPrincipal() {
        throw new Error("Unexpected disconnect");
      },
      async grantClientAccess() {
        throw new Error("Unexpected grant");
      },
    });
    try {
      await act({ revision, newOwnerId: next.id }).expect(204);
      expect(revoked).toEqual([client.id]);
    } finally {
      dispose();
    }
    await act({ revision }).expect(409);
    const observed = await directory(auth, "agents", agentId);
    expect(observed.ownerId).toBe(next.id);
    expect(await db.agentIdentity.findUnique({ where: { agentId } })).toMatchObject({
      installationVersion: 2,
      installationHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      installationId: expect.not.stringMatching(originalId),
      userId: next.id,
    });
    expect(await db.clientAgentAccess.count({ where: { agentId } })).toBe(0);
    expect(
      await db.clientAgentAccessApprovalToken.count({ where: { requestId: pending.id } }),
    ).toBe(0);
    expect(
      await db.clientAgentAccessRequest.findUnique({ where: { id: pending.id } }),
    ).toMatchObject({ status: "revoked", revision: 2 });
    await act({ revision: observed.revision }).expect(204);
    expect(await db.agent.findUnique({ where: { agentId } })).toMatchObject({
      status: "active",
      lastLoginUserId: null,
    });
    const stale = ClientAgentAccessRequest.create({ agentId, clientId: client.id });
    await expect(
      new PrismaPendingClientAgentAccessWriter().writePendingRequests([
        {
          expectedOwnerId: old.id,
          request: stale,
          token: {
            id: randomUUID(),
            requestId: stale.id,
            roundId: stale.roundId,
            createdAt: new Date(),
            expiresAt: new Date(Date.now() + 60000),
          },
        },
      ]),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(await db.auditEvent.count({ where: { agentId, actorUserId: admin.id } })).toBe(2);
  });
});
