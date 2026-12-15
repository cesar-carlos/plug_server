import { randomBytes, randomUUID } from "node:crypto";
import type { SessionLease } from "../../src/domain/repositories/agent_installation.repository.interface";
import { prismaClient } from "../../src/infrastructure/database/prisma/client";
import { PrismaAgentInstallationRepository } from "../../src/infrastructure/repositories/prisma_agent_installation.repository";
import request from "supertest";
import { expect, it } from "vitest";
import { Client } from "../../src/domain/entities/client.entity";
import { createApp } from "../../src/app";
import { approveRegistrationByToken } from "./helpers/approve_registration";
import { seedAgent, seedAgentBinding } from "./helpers/seed_agent";
import { container, getTestRepositoryAccess } from "../../src/shared/di/container";

async function verifyCleanupFences(
  live: SessionLease,
  other: string,
  clientId: string,
): Promise<void> {
  const repo = new PrismaAgentInstallationRepository();
  const hash = randomBytes(32).toString("hex");
  const fresh = async (userId = live.userId): Promise<string> => {
    const id = randomUUID();
    await repo.seedProvisional(id, userId, hash);
    return id;
  };
  const protectedStub = async (id: string): Promise<void> => {
    expect(await repo.retire(live, id, hash)).toBe(false);
    expect(await prismaClient.agentIdentity.count({ where: { agentId: id } })).toBe(1);
  };
  await protectedStub(await fresh(other));
  const legacy = randomUUID();
  await seedAgent({ agentId: legacy, name: "Agent " + legacy });
  await seedAgentBinding(live.userId, legacy);
  await repo.seedProvisional(legacy, live.userId, hash);
  await protectedStub(legacy);
  const linked = await fresh();
  await getTestRepositoryAccess().clientAgentAccess.addAccess(clientId, linked);
  await protectedStub(linked);
  const pending = await fresh();
  await prismaClient.clientAgentAccessRequest.create({ data: { clientId, agentId: pending } });
  await protectedStub(pending);
  const profile = await fresh();
  await prismaClient.agent.update({ where: { agentId: profile }, data: { notes: "Keep" } });
  await protectedStub(profile);
  const history = await fresh();
  await prismaClient.agentProfileRevision.create({
    data: {
      agentId: history,
      profileVersion: 1,
      source: "http",
      changedFields: [],
      snapshotJson: {},
    },
  });
  await protectedStub(history);
  const key = await fresh();
  await prismaClient.agentProfileWriteIdempotency.create({
    data: {
      agentId: key,
      dedupeKey: randomUUID(),
      patchFingerprint: hash,
      resultingProfileVersion: 0,
    },
  });
  await protectedStub(key);
  const diagnostic = await fresh();
  await prismaClient.agentAutoUpdateDiagnostics.create({
    data: { agentId: diagnostic, appVersion: "1", checkedAt: new Date(), source: "test" },
  });
  await protectedStub(diagnostic);
  const id = await fresh();
  expect(await repo.retire(live, id, "0".repeat(64))).toBe(false);
  expect(await repo.retire({ ...live, lease: randomUUID() }, id, hash)).toBe(false);
  const session = { agentId: id, userId: live.userId, version: 0, lease: randomUUID() };
  expect(await repo.claim(session, false, hash)).toBe(true);
  await protectedStub(id);
  await repo.release(session, true);
  await protectedStub(id);
  const race = await fresh();
  const [claim, retired] = await Promise.all([
    repo.claim({ ...session, agentId: race }, false, hash),
    repo.retire(live, race, hash),
  ]);
  expect([claim, retired].filter(Boolean)).toHaveLength(1);
  expect(await prismaClient.agent.count({ where: { agentId: race } })).toBe(claim ? 1 : 0);
}
const app = createApp();
const post = (path: string): request.Test => request(app).post("/api/v1/" + path);
const credentials = (): { installationId: string; installationSecret: string } => ({
  installationId: randomUUID(),
  installationSecret: randomBytes(32).toString("hex"),
});
const owner = async (): Promise<{
  email: string;
  password: string;
  userId: string;
  token: string;
}> => {
  const email = randomUUID() + "@test.com",
    password = "Ownership1";
  const reg = await post("auth/register").send({ email, password }).expect(201);
  await approveRegistrationByToken(app, reg.body.approvalToken);
  const login = await post("auth/login").send({ email, password }).expect(200);
  return {
    email,
    password,
    userId: reg.body.user.id as string,
    token: login.body.accessToken as string,
  };
};
it("recovers only the original owner's offline ID, fences stale tokens and preserves the catalog", async () => {
  const a = await owner(),
    b = await owner(),
    agentId = randomUUID();
  await seedAgent({ agentId, name: "Existing", cnpjCpf: "11222333000181" });
  await seedAgentBinding(a.userId, agentId);
  const access = getTestRepositoryAccess().clientAgentAccess;
  const clientId = randomUUID();
  await getTestRepositoryAccess().client.save(
    Client.create({
      id: clientId,
      userId: a.userId,
      email: clientId + "@test.com",
      name: "Sample",
      lastName: "Client",
      passwordHash: "disabled",
      status: "active",
    }),
  );
  await access.addAccess(clientId, agentId);
  await access.setClientToken(clientId, agentId, "client-test-token");
  const link = await access.findByClientAndAgent(clientId, agentId);
  expect(link).not.toBeNull();
  const login = (fields = {}): request.Test =>
    post("auth/agent-login").send({ email: a.email, password: a.password, agentId, ...fields });
  const original = await login().expect(200);
  const url = "agents/" + agentId + "/recover-installation";
  const recover = (token: string, fields = {}): request.Test =>
    post(url)
      .auth(token, { type: "bearer" })
      .send({ password: a.password, expectedInstallationVersion: 0, ...credentials(), ...fields });
  const list = (): request.Test =>
    request(app).get("/api/v1/me/agents").auth(a.token, { type: "bearer" }).expect(200);
  expect((await list()).body.agents[0]).toMatchObject({ agentId, installationVersion: 0 });
  await recover(b.token).expect(403);
  await recover(a.token, { installationSecret: "invalid" }).expect(400);
  const inactiveId = randomUUID();
  await seedAgent({ agentId: inactiveId, name: "Inactive", status: "inactive" });
  await seedAgentBinding(a.userId, inactiveId);
  await post("agents/" + inactiveId + "/recover-installation")
    .auth(a.token, { type: "bearer" })
    .send({ ...credentials(), password: a.password, expectedInstallationVersion: 0 })
    .expect(403);
  await recover(original.body.accessToken).expect(403);
  await recover(a.token, { password: "bad" }).expect(403);
  const options = [credentials(), credentials()];
  const responses = await Promise.all(options.map((c) => recover(a.token, c)));
  expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
  const chosen = options[responses.findIndex((r) => r.status === 200)]!;
  const response = responses.find((r) => r.status === 200)!;
  expect(response.body).toEqual({
    agentId,
    installationVersion: 1,
    installationId: chosen.installationId,
  });
  expect(responses.find((r) => r.status === 409)?.body.code).toBe("INSTALLATION_CHANGED");
  expect((await list()).body.agents).toContainEqual(
    expect.objectContaining({ agentId, name: "Existing", installationVersion: 1 }),
  );
  expect(JSON.stringify((await list()).body)).not.toContain(chosen.installationSecret);
  expect(await getTestRepositoryAccess().agentIdentity.findOwnerUserId(agentId)).toBe(a.userId);
  await recover(a.token, chosen).expect(200, response.body);
  expect(await access.findByClientAndAgent(clientId, agentId)).toEqual(link);
  await login().expect(403);
  await login({ ...chosen, installationSecret: "0".repeat(64) }).expect(403);
  await post("auth/refresh").send({ refreshToken: original.body.refreshToken }).expect(401);
  const read = (token: string): request.Test =>
    request(app)
      .get("/api/v1/agents/catalog/" + agentId)
      .auth(token, { type: "bearer" });
  await read(original.body.accessToken).expect(401);
  const current = await login(chosen).expect(200);
  const fresh = await post("auth/refresh")
    .send({ refreshToken: current.body.refreshToken })
    .expect(200);
  expect((await read(fresh.body.accessToken).expect(200)).body.agent.agentId).toBe(agentId);
  // Two admissions reach the same repository without the local socket registry.
  const sessions = container.agentInstallationService;
  const claims = await Promise.all([
    sessions.claim(agentId, a.userId, 1, true),
    sessions.claim(agentId, a.userId, 1, true),
  ]);
  const winners = claims.filter((lease) => lease !== null);
  expect(winners).toHaveLength(1);
  const live = winners[0]!;
  expect(await sessions.renew(live)).toBe(true);
  if (process.env.CONTAINER_PERSISTENCE_MODE === "prisma") {
    await verifyCleanupFences(live, b.userId, clientId);
  }
  expect((await recover(a.token, { expectedInstallationVersion: 1 }).expect(409)).body.code).toBe(
    "SESSION_ACTIVE",
  );
  await sessions.release(live);
  await recover(a.token, { expectedInstallationVersion: 1 }).expect(200);
  expect(await sessions.renew(live)).toBe(false);
  expect(await access.findByClientAndAgent(clientId, agentId)).toEqual(link);
  await login(chosen).expect(403);
  await read(fresh.body.accessToken).expect(401);
});
