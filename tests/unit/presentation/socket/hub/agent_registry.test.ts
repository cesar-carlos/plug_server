import { afterEach, describe, expect, it, vi } from "vitest";

import { agentRegistry } from "../../../../../src/presentation/socket/hub/registries/agent_registry";
import { env } from "../../../../../src/shared/config/env";

describe("agent_registry session policies", () => {
  it("projects only twenty snapshots from ten thousand connected agents", () => {
    for (let index = 0; index < 10_000; index++)
      agentRegistry.upsert({
        agentId: `page-${index}`,
        socketId: `socket-${index}`,
        userId: null,
        capabilities: {},
      });
    for (let index = 0; index < 10_000; index++) agentRegistry.touchLiveness(`page-${index}`);
    const iso = vi.spyOn(Date.prototype, "toISOString");
    const page = agentRegistry.listPage({ page: 2, pageSize: 20 });
    expect(page.total).toBe(10_000);
    expect(page.items).toHaveLength(20);
    expect(page.items[0]?.agentId).toBe("page-20");
    expect(iso).toHaveBeenCalledTimes(20);
    iso.mockClear();
    expect(agentRegistry.listPage({ page: 2, pageSize: 20 })).toEqual(page);
    expect(iso).not.toHaveBeenCalled();
    agentRegistry.touchLiveness("page-27");
    agentRegistry.listPage({ page: 2, pageSize: 20 });
    expect(iso).toHaveBeenCalledTimes(1);
    iso.mockClear();
    expect(agentRegistry.listIds()).toHaveLength(10_000);
    expect(iso).not.toHaveBeenCalled();
    const subset = agentRegistry.listPage({
      allowedIds: new Set(["page-100", "missing", "page-3", "page-7"]),
      page: 2,
      pageSize: 1,
    });
    expect(subset.total).toBe(3);
    expect(subset.items.map((item) => item.agentId)).toEqual(["page-3"]);
    expect(agentRegistry.listPage({ page: 9999, pageSize: 20 }).items).toEqual([]);
    iso.mockRestore();
  });
  afterEach(() => {
    vi.useRealTimers();
    agentRegistry.clear();
  });

  it("exposes hot-path peek helpers without requiring public snapshots", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    agentRegistry.registerAgentSession({
      agentId: "ag-peek",
      socketId: "sock-peek",
      userId: "u1",
      capabilities: { compressions: ["gzip"] },
      policy: "reject_active",
      isPeerConnected: () => false,
    });

    expect(agentRegistry.isRegistered("ag-peek")).toBe(true);
    expect(agentRegistry.getSocketIdByAgentId("ag-peek")).toBe("sock-peek");
    expect(agentRegistry.getAgentIdBySocketId("sock-peek")).toBe("ag-peek");
    expect(agentRegistry.getAgentIdBySocketId("unknown")).toBeNull();
    expect(agentRegistry.getCapabilitiesByAgentId("ag-peek")).toEqual({ compressions: ["gzip"] });
    expect(agentRegistry.getHealthPiggybackFreshnessThresholdMs("ag-peek")).toBeNull();
    expect(agentRegistry.touchLiveness("ag-peek", { socketId: "sock-peek" })).toBe(true);

    vi.advanceTimersByTime(5_000);
    expect(agentRegistry.listIdleRefs(1_000)).toEqual([
      { agentId: "ag-peek", socketId: "sock-peek" },
    ]);
  });

  it("caches health piggyback freshness threshold at register when negotiated", () => {
    agentRegistry.registerAgentSession({
      agentId: "ag-piggyback",
      socketId: "sock-piggyback",
      userId: "u1",
      capabilities: {
        extensions: {
          healthPiggyback: { intervalRequests: 50, freshnessThresholdMs: 12_000 },
        },
      },
      policy: "reject_active",
      isPeerConnected: () => false,
    });

    expect(agentRegistry.getHealthPiggybackFreshnessThresholdMs("ag-piggyback")).toBe(12_000);
  });

  it("reject_active blocks when peer socket is connected", () => {
    const alive = new Set(["sock-a"]);
    const first = agentRegistry.registerAgentSession({
      agentId: "ag-r",
      socketId: "sock-a",
      userId: "u1",
      capabilities: {},
      policy: "reject_active",
      isPeerConnected: (sid) => alive.has(sid),
    });
    expect(first.ok).toBe(true);

    const second = agentRegistry.registerAgentSession({
      agentId: "ag-r",
      socketId: "sock-b",
      userId: "u1",
      capabilities: {},
      policy: "reject_active",
      isPeerConnected: (sid) => alive.has(sid),
    });
    expect(second).toEqual({ ok: false, reason: "SESSION_ACTIVE" });
    expect(agentRegistry.findByAgentId("ag-r")?.socketId).toBe("sock-a");
    expect(
      agentRegistry.wouldRejectActiveSession({
        agentId: "ag-r",
        socketId: "sock-b",
        policy: "reject_active",
        isPeerConnected: (sid) => alive.has(sid),
      }),
    ).toBe(true);
  });

  it("reject_active allows replacement when peer is not connected", () => {
    const first = agentRegistry.registerAgentSession({
      agentId: "ag-dead",
      socketId: "sock-old",
      userId: "u1",
      capabilities: {},
      policy: "reject_active",
      isPeerConnected: () => false,
    });
    expect(first.ok).toBe(true);

    const second = agentRegistry.registerAgentSession({
      agentId: "ag-dead",
      socketId: "sock-new",
      userId: "u1",
      capabilities: {},
      policy: "reject_active",
      isPeerConnected: () => false,
    });
    expect(second.ok).toBe(true);
    expect(agentRegistry.findByAgentId("ag-dead")?.socketId).toBe("sock-new");
    expect(agentRegistry.getAgentIdBySocketId("sock-old")).toBeNull();
    expect(agentRegistry.getAgentIdBySocketId("sock-new")).toBe("ag-dead");
    agentRegistry.removeBySocketId("sock-new");
    expect(agentRegistry.getAgentIdBySocketId("sock-new")).toBeNull();
  });

  it("takeover_disconnect_previous returns replacedSocketId when peer alive", () => {
    const alive = new Set(["sock-1"]);
    agentRegistry.registerAgentSession({
      agentId: "ag-t",
      socketId: "sock-1",
      userId: "u1",
      capabilities: {},
      policy: "takeover_disconnect_previous",
      isPeerConnected: (sid) => alive.has(sid),
    });

    const next = agentRegistry.registerAgentSession({
      agentId: "ag-t",
      socketId: "sock-2",
      userId: "u1",
      capabilities: {},
      policy: "takeover_disconnect_previous",
      isPeerConnected: (sid) => alive.has(sid),
    });
    expect(next.ok).toBe(true);
    if (!next.ok) {
      throw new Error("unexpected");
    }
    expect(next.replacedSocketId).toBe("sock-1");
    expect(agentRegistry.findByAgentId("ag-t")?.socketId).toBe("sock-2");
  });

  it("starts a fresh connectedAt timestamp when a session moves to another socket", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-08T10:00:00.000Z"));
    agentRegistry.registerAgentSession({
      agentId: "ag-time",
      socketId: "sock-old",
      userId: "u1",
      capabilities: {},
      policy: "takeover_disconnect_previous",
      isPeerConnected: () => true,
    });

    vi.setSystemTime(new Date("2026-05-08T10:05:00.000Z"));
    agentRegistry.registerAgentSession({
      agentId: "ag-time",
      socketId: "sock-new",
      userId: "u1",
      capabilities: {},
      policy: "takeover_disconnect_previous",
      isPeerConnected: () => true,
    });

    expect(agentRegistry.findByAgentId("ag-time")?.connectedAt).toBe("2026-05-08T10:05:00.000Z");
  });

  it("sync registration blocks reject_active race via single synchronous path", () => {
    const alive = new Set(["s1"]);
    agentRegistry.registerAgentSession({
      agentId: "race",
      socketId: "s1",
      userId: "u1",
      capabilities: {},
      policy: "reject_active",
      isPeerConnected: (sid) => alive.has(sid),
    });

    const r2 = agentRegistry.registerAgentSession({
      agentId: "race",
      socketId: "s2",
      userId: "u1",
      capabilities: {},
      policy: "reject_active",
      isPeerConnected: (sid) => alive.has(sid),
    });
    expect(r2).toEqual({ ok: false, reason: "SESSION_ACTIVE" });
  });

  it("keeps one canonical agent per socket when a socket is reused for another agent id", () => {
    agentRegistry.registerAgentSession({
      agentId: "agent-old",
      socketId: "sock-reused",
      userId: "u1",
      capabilities: {},
      policy: "legacy_silent_takeover",
      isPeerConnected: () => true,
    });

    const next = agentRegistry.registerAgentSession({
      agentId: "agent-new",
      socketId: "sock-reused",
      userId: "u1",
      capabilities: {},
      policy: "legacy_silent_takeover",
      isPeerConnected: () => true,
    });

    expect(next.ok).toBe(true);
    expect(agentRegistry.findByAgentId("agent-old")).toBeNull();
    expect(agentRegistry.findBySocketId("sock-reused")?.agentId).toBe("agent-new");
    expect(agentRegistry.listAll().map((agent) => agent.agentId)).toEqual(["agent-new"]);
  });

  it("returns replacedSocketId under legacy_silent_takeover when a live peer is remapped", () => {
    const alive = new Set(["sock-old"]);
    agentRegistry.registerAgentSession({
      agentId: "agent-1",
      socketId: "sock-old",
      userId: "u1",
      capabilities: {},
      policy: "legacy_silent_takeover",
      isPeerConnected: (sid) => alive.has(sid),
    });

    const next = agentRegistry.registerAgentSession({
      agentId: "agent-1",
      socketId: "sock-new",
      userId: "u1",
      capabilities: {},
      policy: "legacy_silent_takeover",
      isPeerConnected: (sid) => alive.has(sid),
    });

    expect(next).toMatchObject({ ok: true, replacedSocketId: "sock-old" });
    expect(agentRegistry.findBySocketId("sock-new")?.agentId).toBe("agent-1");
  });

  it("keeps explicit_ack agents not-ready until markProtocolReady touch", () => {
    agentRegistry.registerAgentSession({
      agentId: "ag-explicit",
      socketId: "s1",
      userId: "u1",
      capabilities: { extensions: { protocolReadyAck: true } },
      policy: "reject_active",
      isPeerConnected: () => false,
    });
    expect(agentRegistry.getProtocolReadyMode("ag-explicit")).toBe("explicit_ack");
    expect(agentRegistry.getProtocolReadiness("ag-explicit").ready).toBe(false);
    agentRegistry.touch("ag-explicit", { socketId: "s1" });
    expect(agentRegistry.getProtocolReadiness("ag-explicit").ready).toBe(false);
    agentRegistry.touch("ag-explicit", { markProtocolReady: true, socketId: "s1" });
    expect(agentRegistry.getProtocolReadiness("ag-explicit").ready).toBe(true);
  });
});

describe("agent_registry dispatch policy negotiation", () => {
  afterEach(() => {
    agentRegistry.clear();
  });

  it("falls back to hub defaults when agent has no capability hints", () => {
    agentRegistry.upsert({
      agentId: "agent-default",
      socketId: "socket-default",
      userId: "user-1",
      capabilities: {},
    });

    const policy = agentRegistry.resolveEffectiveDispatchPolicy("agent-default");
    expect(policy.maxRows).toBe(1_000_000);
    expect(policy.maxBatchSize).toBe(32);
    expect(policy.maxConcurrentStreams).toBe(1);
    expect(policy.allowsGzip).toBe(true);
    expect(policy.allowsNoneCompression).toBe(true);
  });

  it("applies minimum between hub contract and agent-advertised limits", () => {
    agentRegistry.upsert({
      agentId: "agent-limited",
      socketId: "socket-limited",
      userId: "user-2",
      capabilities: {
        compressions: ["none"],
        limits: {
          max_rows: 250,
          max_batch_size: 8,
          max_concurrent_streams: 1,
        },
      },
    });

    const policy = agentRegistry.resolveEffectiveDispatchPolicy("agent-limited");
    expect(policy.maxRows).toBe(250);
    expect(policy.maxBatchSize).toBe(8);
    expect(policy.maxConcurrentStreams).toBe(1);
    expect(policy.allowsGzip).toBe(false);
    expect(policy.allowsNoneCompression).toBe(true);
  });

  it("rejects replacing a connected agent owned by another user", () => {
    const first = agentRegistry.upsert({
      agentId: "agent-owned",
      socketId: "socket-1",
      userId: "user-1",
      capabilities: {},
    });
    expect(first.ok).toBe(true);

    const second = agentRegistry.upsert({
      agentId: "agent-owned",
      socketId: "socket-2",
      userId: "user-2",
      capabilities: {},
    });

    expect(second).toEqual({ ok: false, reason: "OWNED_BY_ANOTHER_USER" });
    expect(agentRegistry.findByAgentId("agent-owned")?.socketId).toBe("socket-1");
  });

  it("only touches liveness when the caller socket is canonical", () => {
    agentRegistry.upsert({
      agentId: "agent-touch",
      socketId: "socket-current",
      userId: "user-1",
      capabilities: {},
    });

    expect(agentRegistry.touch("agent-touch", { socketId: "socket-stale" })).toBeNull();
    expect(agentRegistry.touch("agent-touch", { socketId: "socket-current" })?.agentId).toBe(
      "agent-touch",
    );
  });

  it("lists agents whose lastSeenAt exceeds the idle threshold", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-08T10:00:00.000Z"));
    agentRegistry.registerAgentSession({
      agentId: "ag-idle",
      socketId: "sock-idle",
      userId: "u1",
      capabilities: {},
      policy: "reject_active",
      isPeerConnected: () => true,
    });
    agentRegistry.registerAgentSession({
      agentId: "ag-active",
      socketId: "sock-active",
      userId: "u1",
      capabilities: {},
      policy: "reject_active",
      isPeerConnected: () => true,
    });

    vi.setSystemTime(new Date("2026-05-08T10:02:00.000Z"));
    agentRegistry.touch("ag-active", { socketId: "sock-active" });

    const idle = agentRegistry.listIdle(60_000);
    expect(idle.map((agent) => agent.agentId)).toEqual(["ag-idle"]);
  });

  it("clamps requested stream pull windows to the hub maximum when the agent has no max hint", () => {
    agentRegistry.upsert({
      agentId: "agent-window",
      socketId: "socket-window",
      userId: "user-1",
      capabilities: {},
    });

    expect(
      agentRegistry.resolveStreamPullWindow(
        "agent-window",
        1,
        env.socketRestStreamPullMaxWindowSize + 10,
      ),
    ).toBe(env.socketRestStreamPullMaxWindowSize);
  });

  it("clamps recommended stream pull windows to the hub maximum when the agent has no max hint", () => {
    agentRegistry.upsert({
      agentId: "agent-recommended-window",
      socketId: "socket-recommended-window",
      userId: "user-1",
      capabilities: {
        extensions: {
          recommendedStreamPullWindowSize: env.socketRestStreamPullMaxWindowSize + 10,
        },
      },
    });

    expect(agentRegistry.resolveStreamPullWindow("agent-recommended-window", 1)).toBe(
      env.socketRestStreamPullMaxWindowSize,
    );
  });

  it("respects an agent stream pull max lower than the hub maximum", () => {
    agentRegistry.upsert({
      agentId: "agent-small-window",
      socketId: "socket-small-window",
      userId: "user-1",
      capabilities: {
        extensions: {
          maxStreamPullWindowSize: 7,
        },
      },
    });

    expect(agentRegistry.resolveStreamPullWindow("agent-small-window", 1, 100)).toBe(7);
  });
});
