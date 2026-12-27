import { randomBytes, randomUUID } from "node:crypto";
import type { Socket } from "socket.io-client";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generateVAPIDKeys } from "web-push";
import { prismaClient } from "../../src/infrastructure/database/prisma/client";
import { socketEvents } from "../../src/shared/constants/socket_events";
import { decodePayloadFrame, encodePayloadFrame } from "../../src/shared/utils/payload_frame";
import { isRecord } from "../../src/shared/utils/rpc_types";
import { registerOwnerSession, registerOwnerAndClientSession } from "./helpers/client_sessions";
import {
  connectAgent,
  emitRegistration,
  registerAgentAndWaitReady,
  seedRelayAgentFixture,
  waitForEvent,
} from "./helpers/distributed_agent";
import {
  spawnDistributedHubProcess,
  type DistributedHubProcess,
} from "./helpers/distributed_hub_process";
import {
  assertInfrastructureOrSkip,
  integrationHookTimeoutMs,
  probeDistributedRedisInfrastructure,
  type InfrastructureProbeResult,
} from "./helpers/integration_infrastructure";

const get = (base: string, path: string, token: string): request.Test =>
  request(base)
    .get("/api/v1" + path)
    .auth(token, { type: "bearer" });

// Real Socket.IO transport. The peer only answers synthetic requests and never runs SQL or actions.
const answerCommands = (socket: Socket, agentId: string): Map<string, string[]> => {
  const calls = new Map<string, string[]>();
  socket.on(socketEvents.rpcRequest, (raw: unknown) => {
    const frame = decodePayloadFrame(raw);
    if (!frame.ok || !isRecord(frame.value.data)) throw new Error("Malformed RPC frame");
    const { id, method } = frame.value.data;
    if (typeof id !== "string" || typeof method !== "string")
      throw new Error("Missing correlation");
    calls.set(id, [...(calls.get(id) ?? []), method]);
    const result =
      method === "agent.getProfile"
        ? {
            agent_id: agentId,
            profile: { name: "Temporary profile" },
            profile_version: 1,
            updated_at: new Date().toISOString(),
          }
        : { fixture: agentId };
    socket.emit(
      socketEvents.rpcResponse,
      encodePayloadFrame({ jsonrpc: "2.0", id, result }, { requestId: id }),
    );
  });
  return calls;
};
describe("Management on two Prisma/Redis replicas", () => {
  let first: DistributedHubProcess | undefined, second: DistributedHubProcess | undefined;
  let a: string, b: string, probe: InfrastructureProbeResult;
  const sockets: Socket[] = [];
  const connect = async (base: string, token: string): Promise<Socket> => {
    const socket = await connectAgent(base, token);
    sockets.push(socket);
    return socket;
  };
  beforeAll(async () => {
    const infra = await probeDistributedRedisInfrastructure();
    probe = infra.probe;
    if (!probe.ok) return;
    const options = {
      socketIoRedisAdapterUrl: infra.socketIoRedisAdapterUrl,
      restSocketEventIdempotencyRedisUrl: infra.restSocketEventIdempotencyRedisUrl,
      agentHubPresenceRedisUrl: infra.socketIoRedisAdapterUrl,
      pwaKeys: generateVAPIDKeys(),
    };
    first = await spawnDistributedHubProcess({
      ...options,
      hubInstanceId: "management-a-" + randomUUID(),
    });
    second = await spawnDistributedHubProcess({
      ...options,
      hubInstanceId: "management-b-" + randomUUID(),
    });
    a = first.baseUrl;
    b = second.baseUrl;
    expect(a).not.toBe(b);
  }, integrationHookTimeoutMs);
  beforeEach((ctx) => assertInfrastructureOrSkip(ctx, probe));
  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.disconnect();
  });
  afterAll(async () => {
    await Promise.all([first?.close(), second?.close()]);
  });

  it("F03 F04 I03 isolates remote presence and revokes access on both replicas", async () => {
    const f = await seedRelayAgentFixture(a, randomUUID());
    const other = await registerOwnerAndClientSession(b);
    const live = await connect(b, f.agentAccessToken);
    answerCommands(live, f.agentId);
    await registerAgentAndWaitReady(live, f.agentId);
    const detail = "/client/me/agents/" + f.agentId;
    await expect
      .poll(
        async () =>
          (await get(a, detail, f.clientAccessToken).expect(200)).body.agent?.capabilityScope,
        { timeout: 5000 },
      )
      .toBe("remote");
    const assertAccess = async (url: string): Promise<void> => {
      const own = await get(url, "/me/agents", f.ownerAccessToken).expect(200);
      expect(own.body.agents).toContainEqual(expect.objectContaining({ agentId: f.agentId }));
      const foreign = await get(url, "/me/agents", other.owner.accessToken).expect(200);
      expect(foreign.body.agents).toEqual([]);
      const catalog = await get(url, "/agents/catalog", f.ownerAccessToken).expect(200);
      expect(catalog.body.agents).toContainEqual(expect.objectContaining({ agentId: f.agentId }));
      await get(url, "/agents/catalog/" + f.agentId, other.owner.accessToken).expect(403);
      // H021 lists local sockets. Redis-backed presence is exposed on Client detail.
      const local = await get(url, "/agents?scope=personal", f.ownerAccessToken).expect(200);
      expect(local.body.agents).toEqual(
        url === b ? [expect.objectContaining({ agentId: f.agentId })] : [],
      );
      const allowed = await get(url, detail, f.clientAccessToken).expect(200);
      expect(allowed.body.agent).toMatchObject({
        isHubConnected: true,
        capabilityScope: url === a ? "remote" : "local",
      });
      expect([403, 404]).toContain((await get(url, detail, other.client.accessToken)).status);
    };
    await Promise.all([assertAccess(a), assertAccess(b)]);
    await request(a)
      .delete("/api/v1/me/agents/" + f.agentId + "/clients/" + f.clientId)
      .auth(f.ownerAccessToken, { type: "bearer" })
      .expect(200);
    const denied = await Promise.all([a, b].map((url) => get(url, detail, f.clientAccessToken)));
    for (const response of denied) expect([403, 404]).toContain(response.status);
    expect(live.connected).toBe(true);
  });

  it("F04 F07 F08 correlates live HTTP commands with a synthetic socket peer", async () => {
    const f = await seedRelayAgentFixture(a, randomUUID());
    const live = await connect(b, f.agentAccessToken);
    const calls = answerCommands(live, f.agentId);
    await registerAgentAndWaitReady(live, f.agentId);
    const blockedId = randomUUID();
    const blocked = await request(b)
      .post("/api/v1/agents/commands")
      .auth(f.clientAccessToken, { type: "bearer" })
      .send({
        agentId: f.agentId,
        command: {
          jsonrpc: "2.0",
          method: "agent.action.listAvailable",
          id: blockedId,
          params: {},
        },
      })
      .expect(409);
    expect(blocked.body.code).toBe("CAPABILITY_UNAVAILABLE");
    expect(calls.has(blockedId)).toBe(false);
    const commands = [
      { method: "agent.getHealth", params: {} },
      { method: "agent.getProfile", params: {} },
      { method: "rpc.discover", params: {} },
      {
        method: "agent.action.validateRun",
        params: { action_id: "fixture", idempotency_key: randomUUID() },
      },
      { method: "sql.execute", params: { sql: "SELECT 1" } },
      { method: "sql.executeBatch", params: { commands: [{ sql: "SELECT 1" }] } },
      { method: "sql.cancel", params: { execution_id: randomUUID() } },
    ];
    for (const command of commands) {
      const id = randomUUID();
      const send = (): request.Test =>
        request(a)
          .post("/api/v1/agents/commands")
          .send({ agentId: f.agentId, command: { jsonrpc: "2.0", id, ...command } });
      await send().expect(401);
      expect(calls.has(id)).toBe(false);
      const reply = await send().auth(f.clientAccessToken, { type: "bearer" });
      expect(reply.status, command.method + " " + reply.body.code).toBe(200);
      expect(reply.body.response, command.method).toMatchObject({
        success: true,
        item: {
          id,
          result:
            command.method === "agent.getProfile"
              ? { agent_id: f.agentId }
              : { fixture: f.agentId },
        },
      });
      expect(calls.get(id)).toEqual([command.method]);
    }
  });

  it("F05 persists authenticated H069 H070 and isolates subscription owners", async () => {
    const owner = await registerOwnerAndClientSession(a),
      other = await registerOwnerAndClientSession(b);
    const installationId = randomUUID(),
      path = "/api/v1/client/me/pwa/subscriptions/" + installationId;
    const body = {
      endpoint: "https://fcm.googleapis.com/fcm/send/" + randomUUID(),
      keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString("base64url") },
    };
    const put = (t: string): request.Test =>
      request(a).put(path).auth(t, { type: "bearer" }).send(body);
    const del = (t: string): request.Test => request(b).delete(path).auth(t, { type: "bearer" });
    const check = (): Promise<{ clientId: string } | null> =>
      prismaClient.pwaSubscription.findUnique({
        where: { installationId },
        select: { clientId: true },
      });
    await request(a).put(path).send(body).expect(401);
    await request(b).delete(path).expect(401);
    expect(await check()).toBeNull();
    await put(owner.client.accessToken).expect(204);
    expect(await check()).toEqual({ clientId: owner.client.clientId });
    await put(owner.client.accessToken).expect(204);
    await put(other.client.accessToken).expect(409);
    await del(other.client.accessToken).expect(204);
    expect(await check()).toEqual({ clientId: owner.client.clientId });
    await del(owner.client.accessToken).expect(204);
    expect(await check()).toBeNull();
    await del(owner.client.accessToken).expect(204);
  });

  it("F09 invalidates a warm session through blocking and reactivation", async () => {
    const admin = await registerOwnerSession(a),
      owner = await registerOwnerSession(b);
    await prismaClient.user.update({ where: { id: admin.userId }, data: { role: "admin" } });
    const login = async (url: string, account: typeof owner): Promise<string> =>
      (
        await request(url)
          .post("/api/v1/auth/login")
          .send({ email: account.email, password: account.password })
          .expect(200)
      ).body.accessToken;
    const token = await login(a, admin);
    const list = (url: string): request.Test => get(url, "/me/agents", owner.accessToken);
    for (const url of [a, b]) {
      await list(url).expect(200);
      await get(url, "/metrics", token).expect(200);
      await get(url, "/metrics", owner.accessToken).expect(403);
    }
    const patch = (url: string, status: string): request.Test =>
      request(url)
        .patch("/api/v1/admin/users/" + owner.userId + "/status")
        .auth(token, { type: "bearer" })
        .send({ status });
    for (const [url, status] of [
      [a, "blocked"],
      [b, "active"],
    ] as const) {
      await patch(url, status).expect(200);
      for (const res of await Promise.all([list(a), list(b)]))
        expect([401, 403]).toContain(res.status);
    }
    await get(a, "/me/agents", await login(b, owner)).expect(200);
  });

  it("F09 F10 protects the lease and rejects stale sockets after H024 recovery", async () => {
    const f = await seedRelayAgentFixture(a, randomUUID());
    const live = await connect(a, f.agentAccessToken);
    await registerAgentAndWaitReady(live, f.agentId);
    const rejection = async (socket: Socket): Promise<string> => {
      const event = waitForEvent<{ reason: string }>(socket, "agent:register_error");
      emitRegistration(socket, f.agentId);
      return (await event).reason;
    };
    expect(await rejection(await connect(b, f.agentAccessToken))).toBe("session_active");
    expect(live.connected).toBe(true);
    const proof = {
      installationId: randomUUID(),
      installationSecret: randomBytes(32).toString("hex"),
    };
    const recover = (): request.Test =>
      request(b)
        .post("/api/v1/agents/" + f.agentId + "/recover-installation")
        .auth(f.ownerAccessToken, { type: "bearer" })
        .send({ ...proof, password: f.owner.password, expectedInstallationVersion: 0 });
    expect((await recover().expect(409)).body.code).toBe("SESSION_ACTIVE");
    const stale = await connect(a, f.agentAccessToken);
    const lease = async (): Promise<string | null> =>
      (
        await prismaClient.agentIdentity.findUniqueOrThrow({
          where: { agentId: f.agentId },
          select: { sessionLease: true },
        })
      ).sessionLease;
    expect(await lease()).not.toBeNull();
    live.disconnect();
    await expect.poll(lease, { timeout: 4000, interval: 120 }).toBeNull();
    const recovered = await recover().expect(200);
    expect(recovered.body).toMatchObject({ agentId: f.agentId, installationVersion: 1 });
    expect(await rejection(stale)).toBe("authentication_failed");
    for (const url of [a, b])
      await expect(connect(url, f.agentAccessToken)).rejects.toThrow("Agent installation revoked");
    const row = await prismaClient.agentIdentity.findUniqueOrThrow({
      where: { agentId: f.agentId },
    });
    expect(row.installationVersion).toBe(1);
    const login = await request(a)
      .post("/api/v1/auth/agent-login")
      .send({ email: f.owner.email, password: f.owner.password, agentId: f.agentId, ...proof })
      .expect(200);
    const next = await connect(b, login.body.accessToken);
    await registerAgentAndWaitReady(next, f.agentId);
    expect(next.connected).toBe(true);
    expect(await lease()).not.toBeNull();
  });
});
