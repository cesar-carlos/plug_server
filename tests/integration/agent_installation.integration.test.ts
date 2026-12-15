import { randomBytes, randomUUID } from "node:crypto";
import request from "supertest";
import { expect, it } from "vitest";
import { Client } from "../../src/domain/entities/client.entity";
import { createApp } from "../../src/app";
import { approveRegistrationByToken } from "./helpers/approve_registration";
import { seedAgent, seedAgentBinding } from "./helpers/seed_agent";
import { container, getTestRepositoryAccess } from "../../src/shared/di/container";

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
