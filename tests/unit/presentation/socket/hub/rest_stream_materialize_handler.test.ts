import { afterEach, describe, expect, it, vi } from "vitest";

import { env } from "../../../../../src/shared/config/env";
import { agentRegistry } from "../../../../../src/presentation/socket/hub/registries/agent_registry";
import {
  type ActiveStreamRoute,
  countRestMaterializeStreamsInFlight,
  getActiveStreamRouteByRequestId,
  resetActiveStreamRegistry,
} from "../../../../../src/presentation/socket/hub/registries/active_stream_registry";
import { relayMetrics } from "../../../../../src/presentation/socket/hub/relay/bridge_relay_health_metrics";
import type { PendingRequest } from "../../../../../src/presentation/socket/hub/registries/rest_pending_requests";
import { startRestStreamMaterialization } from "../../../../../src/presentation/socket/hub/relay/rest_stream_materialize_handler";

const pendingRequest = (agentId: string): PendingRequest => ({
  primaryRequestId: `req-${agentId}`,
  correlationIds: [`req-${agentId}`],
  socketId: "socket-1",
  agentId,
  createdAtMs: Date.now(),
  resolve: () => undefined,
  reject: () => undefined,
  timeoutHandle: setTimeout(() => undefined, 60_000),
  acked: true,
});

const registerAgent = (agentId: string, maxStreamPullWindowSize: number): void => {
  agentRegistry.upsert({
    agentId,
    socketId: "socket-1",
    userId: null,
    capabilities: {
      extensions: {
        recommendedStreamPullWindowSize: 12,
        maxStreamPullWindowSize,
      },
    },
  });
};

describe("startRestStreamMaterialization", () => {
  const requests: PendingRequest[] = [];

  afterEach(() => {
    for (const request of requests) clearTimeout(request.timeoutHandle);
    requests.length = 0;
    resetActiveStreamRegistry();
    agentRegistry.clear();
  });

  const start = (agentId: string): ReturnType<typeof vi.fn> => {
    const request = pendingRequest(agentId);
    requests.push(request);
    const emitPull = vi.fn();
    startRestStreamMaterialization({
      socketId: "socket-1",
      pendingRequest: request,
      decoded: { data: { result: { rows: [] } }, frame: { originalSize: 2 } },
      streamId: `stream-${agentId}`,
      emitRpcStreamPullForRoute: emitPull,
    });
    return emitPull;
  };

  const aggregate = (
    initialRows: unknown[] = [],
  ): {
    route: ActiveStreamRoute;
    resolve: ReturnType<typeof vi.fn>;
    reject: ReturnType<typeof vi.fn>;
    pull: ReturnType<typeof vi.fn>;
  } => {
    const resolve = vi.fn();
    const reject = vi.fn();
    const request = { ...pendingRequest("aggregate"), resolve, reject };
    requests.push(request);
    const pull = vi.fn();
    startRestStreamMaterialization({
      socketId: request.socketId,
      pendingRequest: request,
      decoded: {
        data: { result: { rows: initialRows, stream_id: "s" } },
        frame: { originalSize: 30 },
      },
      streamId: "s",
      emitRpcStreamPullForRoute: pull,
    });
    const route = getActiveStreamRouteByRequestId(request.primaryRequestId)!;
    return { route, resolve, reject, pull };
  };

  it("rejects 1012 received rows when the terminal claims 1013 and never counts a success", () => {
    const before = relayMetrics.restSqlStreamMaterializeCompleted;
    const { route, resolve, reject } = aggregate();
    for (let i = 0; i < 1012; i++) route.onChunk({ chunk_index: i, rows: [{ n: i }] });
    route.onComplete({ total_rows: 1013 });
    expect(reject).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 503 }));
    expect(resolve).not.toHaveBeenCalled();
    expect(relayMetrics.restSqlStreamMaterializeCompleted).toBe(before);
    expect(countRestMaterializeStreamsInFlight()).toBe(0);
  });

  it.each([
    { name: "missing first", indexes: [1] },
    { name: "gap", indexes: [0, 2] },
    { name: "duplicate", indexes: [0, 0] },
    { name: "reordered", indexes: [0, 1, 0] },
    { name: "changing total", indexes: [0, 1], totals: [3, 2] },
    { name: "excess", indexes: [0, 1], totals: [1] },
  ])("rejects $name chunks even with a matching terminal row count", ({ indexes, totals }) => {
    const { route, resolve, reject, pull } = aggregate();
    indexes.forEach((chunk_index, i) =>
      route.onChunk({ chunk_index, rows: [{ n: i }], total_chunks: totals?.[i] }),
    );
    expect(getActiveStreamRouteByRequestId(route.requestId)).toBeUndefined();
    const calls = pull.mock.calls.length;
    route.onComplete({ total_rows: indexes.length });
    expect(resolve).not.toHaveBeenCalled();
    expect(reject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ statusCode: 503 }));
    expect(pull).toHaveBeenCalledTimes(calls);
    expect(countRestMaterializeStreamsInFlight()).toBe(0);
  });

  it("rejects a wire completion without total_rows even when validation is bypassed", () => {
    const { route, resolve, reject } = aggregate();
    route.onChunk({ chunk_index: 0, rows: [{ n: 1 }] });
    route.onComplete({});
    expect(reject).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 503 }));
    expect(resolve).not.toHaveBeenCalled();
  });

  it("rejects a missing final chunk even when no more rows were expected", () => {
    const { route, resolve, reject } = aggregate();
    route.onChunk({ chunk_index: 0, rows: [], total_chunks: 2 });
    route.onComplete({ total_rows: 0 });
    expect(reject).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 503 }));
    expect(resolve).not.toHaveBeenCalled();
  });

  it("counts initial rows, allows repeated row values and accepts an empty indexed chunk", () => {
    const { route, resolve, reject } = aggregate([{ n: 1 }]);
    route.onChunk({ chunk_index: 0, rows: [], total_chunks: 2 });
    route.onChunk({ chunk_index: 1, rows: [{ n: 1 }] });
    route.onComplete({ total_rows: 2 });
    expect(resolve).toHaveBeenCalledWith({ result: { rows: [{ n: 1 }, { n: 1 }], total_rows: 2 } });
    expect(reject).not.toHaveBeenCalled();
  });

  it("should pull the configured REST window when the agent recommends a smaller window", () => {
    registerAgent("agent-wide", 1000);
    const emitPull = start("agent-wide");

    expect(emitPull).toHaveBeenCalledTimes(1);
    expect(emitPull.mock.calls[0]?.[1]).toBe(env.socketRestStreamPullWindowSize);
  });

  it("should clamp the REST pull window to the agent maximum", () => {
    registerAgent("agent-small", 7);
    const emitPull = start("agent-small");

    expect(emitPull).toHaveBeenCalledTimes(1);
    expect(emitPull.mock.calls[0]?.[1]).toBe(7);
  });
});
