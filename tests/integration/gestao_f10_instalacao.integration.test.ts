import { randomBytes, randomUUID } from "node:crypto";

import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../../src/app";
import { container, getTestRepositoryAccess } from "../../src/shared/di/container";
import { approveRegistrationByToken } from "./helpers/approve_registration";
import { seedAgent, seedAgentBinding } from "./helpers/seed_agent";

const app = createApp();
const repositories = getTestRepositoryAccess();

const unique = (label: string): string =>
  `${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

const credentials = (): { installationId: string; installationSecret: string } => ({
  installationId: randomUUID(),
  installationSecret: randomBytes(32).toString("hex"),
});

const registerOwner = async (
  prefix: string,
): Promise<{ userId: string; token: string; email: string; password: string }> => {
  const email = `${unique(prefix)}@test.com`;
  const password = "Owner1234";
  const reg = await request(app).post("/api/v1/auth/register").send({ email, password });
  expect(reg.status).toBe(201);
  await approveRegistrationByToken(app, reg.body.approvalToken as string);
  const login = await request(app).post("/api/v1/auth/login").send({ email, password });
  expect(login.status).toBe(200);
  return {
    userId: reg.body.user.id as string,
    token: login.body.accessToken as string,
    email,
    password,
  };
};

describe("F10 instalação H024 H064 H065 (V15)", () => {
  it("H024 recovers only for the reauthenticated owner and refuses Agent tokens", async () => {
    const owner = await registerOwner("f10-owner");
    const other = await registerOwner("f10-other");
    const agentId = randomUUID();
    await seedAgent({ agentId, name: `F10 Recover ${Date.now()}` });
    await seedAgentBinding(owner.userId, agentId);
    const proof = credentials();
    const recover = (token: string, extra: Record<string, unknown> = {}): request.Test =>
      request(app)
        .post(`/api/v1/agents/${agentId}/recover-installation`)
        .auth(token, { type: "bearer" })
        .send({
          password: owner.password,
          expectedInstallationVersion: 0,
          ...proof,
          ...extra,
        });

    await recover(other.token).expect(403);
    const agentLogin = await request(app).post("/api/v1/auth/agent-login").send({
      email: owner.email,
      password: owner.password,
      agentId,
    });
    expect(agentLogin.status).toBe(200);
    await recover(agentLogin.body.accessToken as string).expect(403);
    await recover(owner.token, { password: "bad" }).expect(403);

    const first = await recover(owner.token);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      agentId,
      installationId: proof.installationId,
      installationVersion: 1,
    });
    expect(JSON.stringify(first.body)).not.toContain(proof.installationSecret);

    const replay = await recover(owner.token);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body);

    const mine = await request(app)
      .get("/api/v1/me/agents")
      .set("Authorization", `Bearer ${owner.token}`);
    expect(mine.status).toBe(200);
    expect(mine.body.agents).toContainEqual(
      expect.objectContaining({ agentId, installationVersion: 1 }),
    );
  });

  it("H024 treats reservation as SESSION_ACTIVE without a live socket and does not infer cleanup", async () => {
    const owner = await registerOwner("f10-reserve");
    const agentId = randomUUID();
    const provisionalId = randomUUID();
    await seedAgent({ agentId, name: `F10 Reserve ${Date.now()}` });
    await seedAgentBinding(owner.userId, agentId);
    await seedAgent({ agentId: provisionalId, name: `F10 Prov ${Date.now()}` });
    await seedAgentBinding(owner.userId, provisionalId);
    const proof = credentials();
    const recover = (): request.Test =>
      request(app)
        .post(`/api/v1/agents/${agentId}/recover-installation`)
        .auth(owner.token, { type: "bearer" })
        .send({
          password: owner.password,
          expectedInstallationVersion: 0,
          ...proof,
          provisional: { agentId: provisionalId, secret: randomBytes(32).toString("hex") },
        });

    const claim = await container.agentInstallationService.claim(agentId, owner.userId, 0, true);
    expect(claim).not.toBeNull();
    if (!claim) {
      return;
    }
    expect((await recover().expect(409)).body.code).toBe("SESSION_ACTIVE");
    await container.agentInstallationService.release(claim);

    const rotated = await recover();
    expect(rotated.status).toBe(200);
    expect(rotated.body.installationVersion).toBe(1);
    expect(await repositories.agent.findById(provisionalId)).not.toBeNull();
    expect(rotated.body.registered).toBeUndefined();
  });

  it("H064 agent-login does not create ownership before register", async () => {
    const owner = await registerOwner("f10-login");
    const agentId = randomUUID();
    await seedAgent({ agentId, name: `F10 Login ${Date.now()}` });

    const login = await request(app).post("/api/v1/auth/agent-login").send({
      email: owner.email,
      password: owner.password,
      agentId,
    });
    expect(login.status).toBe(200);
    expect(login.body.user.agentId).toBe(agentId);
    expect(login.body.user.role).toBe("agent");
    await expect(repositories.agentIdentity.findOwnerUserId(agentId)).resolves.toBeNull();

    const mine = await request(app)
      .get("/api/v1/me/agents")
      .set("Authorization", `Bearer ${owner.token}`);
    expect(mine.status).toBe(200);
    expect(
      (mine.body.agents as Array<{ agentId: string }>).some((row) => row.agentId === agentId),
    ).toBe(false);
  });

  it("H065 requires Agent identity and refuses an old profile revision", async () => {
    const owner = await registerOwner("f10-profile");
    const agentId = randomUUID();
    await seedAgent({ agentId, name: `F10 Profile ${Date.now()}` });
    await seedAgentBinding(owner.userId, agentId);

    const asUser = await request(app)
      .patch(`/api/v1/agents/${agentId}/profile`)
      .auth(owner.token, { type: "bearer" })
      .send({ name: "Novo", expectedProfileVersion: 0 });
    expect(asUser.status).toBe(403);

    const login = await request(app).post("/api/v1/auth/agent-login").send({
      email: owner.email,
      password: owner.password,
      agentId,
    });
    expect(login.status).toBe(200);

    const first = await request(app)
      .patch(`/api/v1/agents/${agentId}/profile`)
      .auth(login.body.accessToken as string, { type: "bearer" })
      .send({ name: "Novo", expectedProfileVersion: 0 });
    expect(first.status).toBe(200);
    expect(first.body.agent.agentId).toBe(agentId);
    expect(first.body.agent.profileVersion).toBe(1);

    const stale = await request(app)
      .patch(`/api/v1/agents/${agentId}/profile`)
      .auth(login.body.accessToken as string, { type: "bearer" })
      .send({ name: "Outro", expectedProfileVersion: 0 });
    expect(stale.status).toBe(409);

    const mine = await request(app)
      .get("/api/v1/me/agents")
      .set("Authorization", `Bearer ${owner.token}`);
    const listed = (
      mine.body.agents as Array<{ agentId: string; installationVersion: number }>
    ).find((row) => row.agentId === agentId);
    expect(listed?.installationVersion).toBe(0);
    expect(first.body.agent.profileVersion).not.toBe(listed?.installationVersion);
  });

  it("does not mount /management/* and does not assume F03 production catalog", async () => {
    const owner = await registerOwner("f10-noop");
    const management = await request(app)
      .get("/api/v1/management/agents")
      .set("Authorization", `Bearer ${owner.token}`);
    expect(management.status).toBe(404);
  });

  it.skip("V15 Windows plug_agente pairing and recover (cooperation unavailable; skip ≠ pass)", () => {
    expect(process.env.GESTAO_F10_PLUG_AGENTE).toBe("ready");
    expect.fail("plug_agente Windows cooperation is not available in this worktree");
  });

  it.skip("V15 reservation on another Prisma replica (no two-replica fixture; skip ≠ pass)", () => {
    expect(process.env.GESTAO_F10_PRISMA_REPLICAS).toBe("2");
    expect.fail("two Prisma replicas are not available in this worktree");
  });

  it.skip("V15 live socket F04 register after recover (no live socket; skip ≠ pass)", () => {
    expect(process.env.GESTAO_F10_LIVE_SOCKET).toBe("1");
    expect.fail("live socket F04 is not assumed in this worktree");
  });
});
