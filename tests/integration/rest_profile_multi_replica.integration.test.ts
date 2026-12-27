import request from "supertest";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { socketEvents } from "../../src/shared/constants/socket_events";
import { decodePayloadFrame, encodePayloadFrame } from "../../src/shared/utils/payload_frame";
import { isRecord } from "../../src/shared/utils/rpc_types";
import {
  spawnDistributedHubProcess,
  type DistributedHubProcess,
} from "./helpers/distributed_hub_process";
import {
  connectAgent,
  registerAgentAndWaitReady,
  seedRelayAgentFixture,
} from "./helpers/distributed_agent";
import {
  assertInfrastructureOrSkip,
  integrationHookTimeoutMs,
  probeDistributedRedisInfrastructure,
  type InfrastructureProbeResult,
} from "./helpers/integration_infrastructure";

describe("REST profiles with two Prisma/Redis replicas", () => {
  let serverA: DistributedHubProcess | undefined, serverB: DistributedHubProcess | undefined;
  let probe: InfrastructureProbeResult = { ok: false, reason: "not started" };
  const sockets: ClientSocket[] = [];
  beforeAll(async () => {
    const infrastructure = await probeDistributedRedisInfrastructure();
    probe = infrastructure.probe;
    if (!probe.ok) return;
    const options = {
      socketIoRedisAdapterUrl: infrastructure.socketIoRedisAdapterUrl,
      restSocketEventIdempotencyRedisUrl: infrastructure.restSocketEventIdempotencyRedisUrl,
      agentHubPresenceRedisUrl: infrastructure.socketIoRedisAdapterUrl,
    };
    serverA = await spawnDistributedHubProcess({
      ...options,
      hubInstanceId: "rest-presence-hub-a",
    });
    serverB = await spawnDistributedHubProcess({
      ...options,
      hubInstanceId: "rest-presence-hub-b",
    });
  }, integrationHookTimeoutMs);
  afterAll(async () => {
    for (const socket of sockets) socket.disconnect();
    await Promise.all([serverA?.close(), serverB?.close()]);
  });
  it("keeps the same agent socket and dispatches REST exactly once across a switch and rollback", async (ctx) => {
    assertInfrastructureOrSkip(ctx, probe);
    if (!serverA || !serverB) throw new Error("Missing distributed hubs");
    const blue = serverA.baseUrl;
    const green = serverB.baseUrl;
    const fixture = await seedRelayAgentFixture(blue, "handover-" + Date.now());
    // A catalog entry may predate both processes. An offline result must not be cached.
    for (const url of [blue, green]) {
      const offline = await request(url)
        .post("/api/v1/agents/commands")
        .set("Authorization", "Bearer " + fixture.clientAccessToken)
        .send({
          agentId: fixture.agentId,
          command: { jsonrpc: "2.0", method: "agent.getHealth", params: {} },
        })
        .expect(200);
      expect(offline.body.requestId).toEqual(expect.any(String));
      expect(offline.body.response).toMatchObject({
        success: false,
        item: { id: offline.body.requestId, error: { code: -32000, message: "agent_offline" } },
      });
    }
    const agent = await connectAgent(blue, fixture.agentAccessToken);
    sockets.push(agent);
    const socketId = agent.id;
    const received: string[] = [];
    agent.on(socketEvents.rpcRequest, (raw: unknown) => {
      const decoded = decodePayloadFrame(raw);
      if (!decoded.ok || !isRecord(decoded.value.data)) throw new Error("Malformed RPC");
      const { id, method } = decoded.value.data;
      if (method !== "agent.getHealth" || typeof id !== "string") return;
      received.push(id);
      agent.emit(
        socketEvents.rpcResponse,
        encodePayloadFrame({ jsonrpc: "2.0", id, result: { ok: true } }, { requestId: id }),
      );
    });
    await registerAgentAndWaitReady(agent, fixture.agentId);
    const command = (url: string, id: string): request.Test =>
      request(url)
        .post("/api/v1/agents/commands")
        .set("Authorization", "Bearer " + fixture.ownerAccessToken)
        .send({
          agentId: fixture.agentId,
          command: { jsonrpc: "2.0", method: "agent.getHealth", id, params: {} },
        });
    await command(blue, "before").expect(200);
    await command(green, "after").expect(200);
    await command(blue, "return").expect(200);
    expect(agent.connected).toBe(true);
    expect(agent.id).toBe(socketId);
    expect(received).toEqual(["before", "after", "return"]);
    agent.disconnect();
  });

  it("revalidates remote REST presence and keeps the persisted fallback across replicas", async (ctx) => {
    assertInfrastructureOrSkip(ctx, probe);
    if (serverA === undefined || serverB === undefined) throw new Error("Missing distributed hubs");
    const fixture = await seedRelayAgentFixture(serverA.baseUrl, `rest-presence-${Date.now()}`);
    const agent = await connectAgent(serverB.baseUrl, fixture.agentAccessToken);
    sockets.push(agent);
    await registerAgentAndWaitReady(agent, fixture.agentId);
    let rpcs = 0;
    agent.on(socketEvents.rpcRequest, (raw: unknown) => {
      const decoded = decodePayloadFrame(raw);
      if (!decoded.ok || !isRecord(decoded.value.data)) throw new Error("Malformed profile RPC");
      const command = decoded.value.data;
      if (command.method !== "agent.getProfile") return;
      rpcs++;
      agent.emit(
        socketEvents.rpcResponse,
        encodePayloadFrame(
          {
            jsonrpc: "2.0",
            id: command.id,
            result: {
              agent_id: fixture.agentId,
              profile: { name: "Remote Refreshed Profile" },
              profile_version: 1,
              updated_at: new Date().toISOString(),
            },
          },
          { requestId: String(command.id) },
        ),
      );
    });
    const local = await request(serverB.baseUrl)
      .get("/api/v1/client/me/agents?refresh=true")
      .set("Authorization", `Bearer ${fixture.clientAccessToken}`);
    expect(local.status).toBe(200);
    expect(local.body.agents[0].name).toBe("Remote Refreshed Profile");
    expect(rpcs).toBe(1);
    await expect
      .poll(
        async () =>
          (
            await request(serverA!.baseUrl)
              .get("/api/v1/client/me/agents")
              .set("Authorization", `Bearer ${fixture.clientAccessToken}`)
          ).body.agents[0].isHubConnected,
        { timeout: 5000 },
      )
      .toBe(true);
    const page = await request(serverA.baseUrl)
      .get("/api/v1/client/me/agents?refresh=true")
      .set("Authorization", `Bearer ${fixture.clientAccessToken}`);
    expect(page.status).toBe(200);
    expect(page.body.agents[0]).toMatchObject({
      name: "Remote Refreshed Profile",
      isHubConnected: true,
    });
    const detail = await request(serverA.baseUrl)
      .get(`/api/v1/client/me/agents/${fixture.agentId}`)
      .set("Authorization", `Bearer ${fixture.clientAccessToken}`);
    expect(detail.status).toBe(200);
    expect(detail.body.agent.isHubConnected).toBe(true);
    expect(detail.body.agent).toMatchObject({
      capabilityScope: "remote",
      sourceIdentity: null,
      sourceSchema: null,
    });
    expect(detail.body.agent).not.toHaveProperty("sourceDiscovery");
    const localDetail = await request(serverB.baseUrl)
      .get(`/api/v1/client/me/agents/${fixture.agentId}`)
      .set("Authorization", `Bearer ${fixture.clientAccessToken}`)
      .expect(200);
    expect(localDetail.body.agent).toMatchObject({
      capabilityScope: "local",
      sourceDiscovery: 1,
      sourceIdentity: 1,
      sourceSchema: 1,
    });
    agent.disconnect();
    await expect
      .poll(
        async () =>
          (
            await request(serverA!.baseUrl)
              .get(`/api/v1/client/me/agents/${fixture.agentId}`)
              .set("Authorization", `Bearer ${fixture.clientAccessToken}`)
          ).body.agent.isHubConnected,
        { timeout: 5000 },
      )
      .toBe(false);
  });
});
