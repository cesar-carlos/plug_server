import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  closeAgentHubPresenceRedis,
  getAgentHubPresencePort,
  initAgentHubPresenceRedis,
  publishBridgeReply,
  waitForBridgeReply,
} from "../../src/infrastructure/redis/presence/agent_hub_presence_redis";
import {
  assertInfrastructureOrSkip,
  integrationHookTimeoutMs,
  probeSocketIoRedisAdapterInfrastructure,
  type InfrastructureProbeResult,
} from "./helpers/integration_infrastructure";

describe("agent hub presence redis (integration)", () => {
  let infrastructureProbe: InfrastructureProbeResult = {
    ok: false,
    reason: "probe not started",
  };

  beforeAll(async () => {
    const infrastructure = await probeSocketIoRedisAdapterInfrastructure();
    infrastructureProbe = infrastructure.probe;
    if (!infrastructureProbe.ok) {
      return;
    }
    process.env.SOCKET_IO_REDIS_ADAPTER_URL = infrastructure.redisUrl;
    process.env.AGENT_HUB_PRESENCE_REDIS_URL = infrastructure.redisUrl;
    process.env.AGENT_HUB_PRESENCE_ENABLED = "true";
    process.env.HUB_INSTANCE_ID = "hub-presence-itest";
    await closeAgentHubPresenceRedis();
    await initAgentHubPresenceRedis();
  }, integrationHookTimeoutMs);

  afterAll(async () => {
    await closeAgentHubPresenceRedis();
  });

  it("receives an immediate owner reply and never publishes an aborted request", async (ctx) => {
    assertInfrastructureOrSkip(ctx, infrastructureProbe);
    const id = randomUUID();
    const send = vi.fn(() => publishBridgeReply(id, "immediate"));
    await expect(waitForBridgeReply(id, 2000, send)).resolves.toBe("immediate");
    await expect.poll(() => publishBridgeReply(id, "late")).toBe(false);
    await expect(waitForBridgeReply(randomUUID(), 2000, send, AbortSignal.abort())).rejects.toThrow(
      /aborted/,
    );
    const controller = new AbortController();
    const pending = waitForBridgeReply(randomUUID(), 2000, send, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow(/aborted/);
    await expect(waitForBridgeReply(randomUUID(), 2000, async () => false)).rejects.toThrow(
      /publish unavailable/,
    );
    expect(send).toHaveBeenCalledOnce();
  });

  it("distinguishes an absent key from an unavailable store for dispatch", async (ctx) => {
    assertInfrastructureOrSkip(ctx, infrastructureProbe);
    const presence = getAgentHubPresencePort();
    const id = randomUUID();
    await expect(presence.resolveRoute(id, "dispatch")).resolves.toBeNull();
    try {
      await closeAgentHubPresenceRedis();
      await expect(presence.resolveRoute(id, "dispatch")).rejects.toThrow(
        "Presence store unavailable",
      );
      await expect(presence.resolveRoute(id)).resolves.toBeNull();
    } finally {
      await initAgentHubPresenceRedis();
    }
  });

  it("upserts, resolves, touches, and removes presence with socket guard", async (ctx) => {
    assertInfrastructureOrSkip(ctx, infrastructureProbe);
    const presence = getAgentHubPresencePort();
    expect(presence.isEnabled).toBe(true);

    const agentId = "00000000-0000-4000-8000-00000000c001";
    await presence.upsert(agentId, {
      hubInstanceId: "hub-presence-itest",
      socketId: "socket-1",
      connectedAtMs: Date.now(),
    });

    expect(await presence.resolveRoute(agentId)).toEqual({
      hubInstanceId: "hub-presence-itest",
    });

    await presence.touch(agentId);
    await presence.removeIfSocketMatches(agentId, "socket-wrong");
    expect(await presence.resolveRoute(agentId)).toEqual({
      hubInstanceId: "hub-presence-itest",
    });

    await presence.removeIfSocketMatches(agentId, "socket-1");
    expect(await presence.resolveRoute(agentId)).toBeNull();
  });

  it("resolves many routes with a single batched lookup", async (ctx) => {
    assertInfrastructureOrSkip(ctx, infrastructureProbe);
    const presence = getAgentHubPresencePort();
    const ids = ["00000000-0000-4000-8000-00000000c101", "00000000-0000-4000-8000-00000000c102"];
    for (const agentId of ids) {
      await presence.upsert(agentId, {
        hubInstanceId: "hub-presence-itest",
        socketId: `socket-${agentId.slice(-4)}`,
        connectedAtMs: Date.now(),
      });
    }
    const routes = await presence.resolveRoutes(ids);
    expect(await presence.resolveRoutesStrict?.([...ids, ids[0]!])).toEqual(routes);
    expect(await presence.resolveRoutesStrict?.([])).toEqual(new Map());
    expect(routes.size).toBe(2);
    for (const agentId of ids) {
      expect(routes.get(agentId)).toEqual({ hubInstanceId: "hub-presence-itest" });
      await presence.removeIfSocketMatches(agentId, `socket-${agentId.slice(-4)}`);
    }
  });
});
