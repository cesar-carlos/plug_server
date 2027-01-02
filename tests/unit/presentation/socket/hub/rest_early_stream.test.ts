import { resetRelayHubHealthAndMetrics } from "../../../../../src/presentation/socket/hub/relay/bridge_relay_health_metrics";
import { createDispatchRpcCommandToAgent } from "../../../../../src/presentation/socket/hub/relay/rpc_bridge_dispatch_command";
import { agentRegistry } from "../../../../../src/presentation/socket/hub/registries/agent_registry";
import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "../../../../../src/shared/config/env";
import { encodePayloadFrame } from "../../../../../src/shared/utils/payload_frame";
import { createRpcBridgeAgentInboundHandlers } from "../../../../../src/presentation/socket/hub/relay/rpc_bridge_agent_inbound";
import { getAgentInboundSequencerMetricsSnapshot } from "../../../../../src/presentation/socket/hub/relay/agent_inbound_sequencer";
import { cleanupPendingRequestsForAgentSocket } from "../../../../../src/presentation/socket/hub/relay/rpc_bridge_lifecycle";
import {
  countRestMaterializeStreamsInFlight,
  getActiveStreamRouteCount,
  resetActiveStreamRegistry,
} from "../../../../../src/presentation/socket/hub/registries/active_stream_registry";
import {
  getRestPendingRequestCount,
  registerRestPendingRequest,
  resetRestPendingRequestsStore,
  type PendingRequest,
} from "../../../../../src/presentation/socket/hub/registries/rest_pending_requests";

const pull = vi.fn();
const bridge = createRpcBridgeAgentInboundHandlers({
  emitToConsumer: () => true,
  emitRpcStreamPullForRoute: pull,
});
const socket = "qa-socket";
const ids = { request_id: "request", stream_id: "stream" };
function setup(
  overrides: Partial<PendingRequest> = {},
): Record<"resolve" | "reject" | "started", ReturnType<typeof vi.fn>> {
  const resolve = vi.fn(),
    reject = vi.fn(),
    started = vi.fn();
  registerRestPendingRequest({
    primaryRequestId: ids.request_id,
    correlationIds: [ids.request_id],
    socketId: socket,
    agentId: "agent",
    createdAtMs: Date.now(),
    resolve,
    reject,
    timeoutHandle: setTimeout(() => undefined, 10000),
    acked: false,
    dispatched: true,
    restStreamAggregate: true,
    jsonRpcMethod: "sql.execute",
    onStreamMaterializeStarted: started,
    ...overrides,
  });
  return { resolve, reject, started };
}
function chunk(
  index: number,
  extra: Record<string, unknown> = {},
  sender = socket,
  frameId = ids.request_id,
): void {
  bridge.handleAgentRpcChunk(
    sender,
    encodePayloadFrame(
      { ...ids, chunk_index: index, rows: [{ n: index + 1 }], ...extra },
      { requestId: frameId },
    ),
  );
}
function complete(total_rows: number, extra: Record<string, unknown> = {}): void {
  bridge.handleAgentRpcComplete(
    socket,
    encodePayloadFrame({ ...ids, total_rows, ...extra }, { requestId: ids.request_id }),
  );
}
function response(stream_id: string | null = ids.stream_id): void {
  bridge.handleAgentRpcResponse(
    socket,
    encodePayloadFrame(
      { jsonrpc: "2.0", id: ids.request_id, result: { stream_id, rows: [{ n: 0 }], row_count: 1 } },
      { requestId: ids.request_id },
    ),
  );
}
async function drain(): Promise<void> {
  await vi.waitFor(() => expect(getAgentInboundSequencerMetricsSnapshot().pendingJobs).toBe(0), {
    interval: 2,
  });
}
function empty(): void {
  expect(getRestPendingRequestCount()).toBe(0);
  expect(getActiveStreamRouteCount()).toBe(0);
  expect(countRestMaterializeStreamsInFlight()).toBe(0);
}
afterEach(() => {
  resetRelayHubHealthAndMetrics();
  resetRestPendingRequestsStore();
  resetActiveStreamRegistry();
  bridge.resetInboundState();
  pull.mockClear();
  vi.restoreAllMocks();
});
describe("native SQL frames before rpc:response", () => {
  it("does not lose six chunks and completion or return HTTP 503 when the response arrives last", async () => {
    const { resolve, reject, started } = setup();
    for (let i = 0; i < 6; i++) chunk(i);
    complete(7);
    await drain();
    expect(resolve).not.toHaveBeenCalled();
    expect(started).not.toHaveBeenCalled();
    response();
    await drain();
    expect(resolve).toHaveBeenCalledWith({
      jsonrpc: "2.0",
      id: "request",
      result: { rows: Array.from({ length: 7 }, (_, n) => ({ n })), row_count: 7, total_rows: 7 },
    });
    expect(started).toHaveBeenCalledOnce();
    expect(reject).not.toHaveBeenCalled();
    expect(getAgentInboundSequencerMetricsSnapshot().chunkWithoutRouteTotal).toBe(0);
    empty();
  });
  it("rejects a first chunk with a foreign body ID instead of waiting for the deadline", async () => {
    const { resolve, reject } = setup();
    chunk(0, { request_id: "unknown" });
    await drain();
    expect(reject).toHaveBeenCalledOnce();
    expect(resolve).not.toHaveBeenCalled();
    empty();
  });
  it("keeps a single credit window when the response arrives between chunks", async () => {
    const { resolve } = setup();
    chunk(0);
    await drain();
    expect(pull).toHaveBeenCalledOnce();
    response();
    chunk(1);
    complete(3);
    await drain();
    expect(pull).toHaveBeenCalledOnce();
    expect(resolve).toHaveBeenCalledOnce();
    empty();
  });
  it("holds an empty completion without asking for more rows", async () => {
    const { resolve } = setup();
    complete(1);
    response();
    await drain();
    expect(resolve).toHaveBeenCalledOnce();
    expect(pull).not.toHaveBeenCalled();
    empty();
  });
  it.each([
    "duplicate",
    "gap",
    "extra",
    "second terminal",
    "terminal error",
    "wrong total",
    "changed stream",
    "missing stream",
    "changed frame",
    "changed response id",
    "invalid rows",
    "byte cap",
    "chunk cap",
    "initial rows cap",
  ] as const)("rejects %s without partial success", async (reason) => {
    const { reject, resolve } = setup();
    if (reason === "initial rows cap")
      vi.spyOn(env, "socketRestSqlStreamMaterializeMaxRows", "get").mockReturnValue(1);
    if (reason === "chunk cap")
      vi.spyOn(env, "socketRestSqlStreamMaterializeMaxChunks", "get").mockReturnValue(1);
    if (reason === "byte cap")
      vi.spyOn(env, "socketRestSqlStreamMaterializeMaxBytes", "get").mockReturnValue(120);
    chunk(0);
    switch (reason) {
      case "duplicate":
        chunk(0);
        break;
      case "gap":
        chunk(2);
        break;
      case "extra":
        complete(2);
        chunk(1);
        break;
      case "second terminal":
        complete(2);
        break;
      case "invalid rows":
        chunk(1, { rows: "invalid" });
        break;
      case "changed frame":
        chunk(1, {}, socket, "foreign");
        break;
      case "chunk cap":
        chunk(1);
        break;
    }
    complete(
      reason === "wrong total"
        ? 5
        : ["chunk cap", "gap", "duplicate", "changed frame"].includes(reason)
          ? 3
          : 2,
      reason === "terminal error" ? { terminal_status: "error" } : {},
    );
    if (reason === "changed response id")
      bridge.handleAgentRpcResponse(
        socket,
        encodePayloadFrame(
          { jsonrpc: "2.0", id: "foreign", result: { stream_id: ids.stream_id, rows: [{}] } },
          { requestId: ids.request_id },
        ),
      );
    else
      response(
        reason === "changed stream" ? "other" : reason === "missing stream" ? null : ids.stream_id,
      );
    await drain();
    expect(reject).toHaveBeenCalledOnce();
    expect(resolve).not.toHaveBeenCalled();
    empty();
  });
  it.each([
    { dispatched: false },
    { guardedQuery: true },
    { jsonRpcMethod: "agent.getHealth" },
    { restStreamAggregate: false },
  ])("never opens a route for %o", async (overrides) => {
    setup(overrides);
    chunk(0);
    complete(1);
    await drain();
    expect(getActiveStreamRouteCount()).toBe(0);
    expect(pull).not.toHaveBeenCalled();
  });
  it("ignores foreign sockets, rejects cross-request mixing and cleans up on disconnect", async () => {
    const { resolve, reject } = setup();
    chunk(0, {}, "another");
    await drain();
    expect(getActiveStreamRouteCount()).toBe(0);
    chunk(0);
    await drain();
    expect(countRestMaterializeStreamsInFlight()).toBe(1);
    chunk(1, { request_id: "other" }, socket, "other");
    await drain();
    expect(cleanupPendingRequestsForAgentSocket(socket)).toBe(1);
    response();
    complete(3);
    await drain();
    expect(resolve).not.toHaveBeenCalled();
    expect(reject).toHaveBeenCalledOnce();
    empty();
  });

  it.each(["abort", "timeout", "timeout awaiting RPC error"])(
    "drops the early stream after %s with no replay or late resolution",
    async (kind) => {
      vi.useFakeTimers();
      try {
        const emit = vi.fn();
        const controller = new AbortController();
        agentRegistry.upsert({
          agentId: "agent",
          socketId: socket,
          userId: null,
          capabilities: {},
        });
        agentRegistry.touch("agent", { markProtocolReady: true, socketId: socket });
        const dispatch = createDispatchRpcCommandToAgent({
          hasRegisteredAgentSocketBridge: () => true,
          findAgentSocketById: () => ({ emit }),
        });
        const pending = dispatch({
          agentId: "agent",
          command: {
            method: "sql.execute",
            id: ids.request_id,
            jsonrpc: "2.0",
            params: { sql: "SELECT 1" },
          },
          timeoutMs: 1000,
          signal: controller.signal,
        });
        const rejected = expect(pending).rejects.toMatchObject({
          statusCode: 503,
          details: { commandDispatched: true, outcomeUnknown: true },
        });
        await vi.advanceTimersByTimeAsync(1);
        const failed = kind === "timeout awaiting RPC error";
        if (failed) complete(0, { terminal_status: "aborted" });
        else {
          chunk(0);
          complete(2);
        }
        await vi.advanceTimersByTimeAsync(1);
        expect(countRestMaterializeStreamsInFlight()).toBe(failed ? 0 : 1);
        if (kind === "abort") controller.abort();
        await vi.advanceTimersByTimeAsync(1000);
        await rejected;
        response();
        await vi.advanceTimersByTimeAsync(1);
        expect(emit.mock.calls.filter(([event]) => event === "rpc:request")).toHaveLength(1);
        empty();
      } finally {
        agentRegistry.clear();
        vi.useRealTimers();
      }
    },
  );
  it("discards provisional rows and preserves the agent's RPC error", async () => {
    const { resolve } = setup();
    chunk(0);
    const error = { code: -32013, message: "busy" };
    bridge.handleAgentRpcResponse(
      socket,
      encodePayloadFrame({ id: ids.request_id, jsonrpc: "2.0", error }),
    );
    await drain();
    expect(resolve).toHaveBeenCalledWith({ jsonrpc: "2.0", id: ids.request_id, error });
    empty();
  });
  it("does not let a foreign request attach rows or finish the owner's stream", async () => {
    const { resolve } = setup();
    chunk(0);
    chunk(1, { request_id: "another" }, socket, "another");
    complete(3, { request_id: "another" });
    complete(2);
    response();
    await drain();
    expect(resolve).toHaveBeenCalledWith(
      expect.objectContaining({
        result: { rows: [{ n: 0 }, { n: 1 }], total_rows: 2, row_count: 2 },
      }),
    );
    empty();
  });

  it.each(["warn", "off"] as const)(
    "cannot inject rows with only a stream id in %s",
    async (mode) => {
      vi.spyOn(env, "socketAgentInboundContractValidation", "get").mockReturnValue(mode);
      const { resolve } = setup();
      chunk(0);
      chunk(1, { request_id: undefined, rows: [{ n: 999 }] });
      complete(3);
      response();
      await drain();
      expect(resolve).not.toHaveBeenCalled();
      empty();
    },
  );
  it("rejects an invalid identifiable first chunk before a route exists", async () => {
    const { reject } = setup();
    chunk(0, { rows: null });
    await drain();
    expect(reject).toHaveBeenCalledOnce();
    empty();
  });

  it("rejects inconsistent transport IDs after confirming an early stream", async () => {
    const { reject, resolve } = setup();
    chunk(0);
    response();
    chunk(1, {}, socket, "another");
    complete(3);
    await drain();
    expect(reject).toHaveBeenCalledOnce();
    expect(resolve).not.toHaveBeenCalled();
    empty();
  });
  it("refuses a second stream with the same id without disrupting its owner", async () => {
    const owner = setup();
    chunk(0);
    await drain();
    const other = setup({ primaryRequestId: "second", correlationIds: ["second"] });
    chunk(0, { request_id: "second" }, socket, "second");
    complete(2);
    response();
    await drain();
    expect(other.reject).toHaveBeenCalledOnce();
    expect(owner.resolve).toHaveBeenCalledOnce();
    empty();
  });

  it("keeps the active stream intact on a direct refusal before the second stream opens", async () => {
    const owner = setup();
    chunk(0);
    await drain();
    const other = setup({ primaryRequestId: "second", correlationIds: ["second"] });
    const failure = { jsonrpc: "2.0", id: "second", error: { code: -32102, message: "Busy" } };
    bridge.handleAgentRpcResponse(socket, encodePayloadFrame(failure, { requestId: "second" }));
    await drain();
    expect(other.resolve).toHaveBeenCalledWith(failure);
    expect(other.reject).not.toHaveBeenCalled();
    expect(other.started).not.toHaveBeenCalled();
    expect(countRestMaterializeStreamsInFlight()).toBe(1);
    expect(pull).toHaveBeenCalledOnce();
    complete(2);
    response();
    await drain();
    expect(owner.resolve).toHaveBeenCalledOnce();
    empty();
  });
  it.each(["aborted", "error"])(
    "preserves the agent error when an early %s arrives with the only slot busy",
    async (status) => {
      const owner = setup();
      chunk(0);
      await drain();
      const other = setup({ primaryRequestId: "second", correlationIds: ["second"] });
      bridge.handleAgentRpcComplete(
        socket,
        encodePayloadFrame(
          { request_id: "second", stream_id: "another", terminal_status: status, total_rows: 0 },
          { requestId: "second" },
        ),
      );
      await drain();
      expect(other.reject).not.toHaveBeenCalled();
      expect(countRestMaterializeStreamsInFlight()).toBe(1);
      const failure = { jsonrpc: "2.0", id: "second", error: { code: -32105, message: "limit" } };
      bridge.handleAgentRpcResponse(socket, encodePayloadFrame(failure, { requestId: "second" }));
      complete(2);
      response();
      await drain();
      expect(other.resolve).toHaveBeenCalledWith(failure);
      expect(other.started).not.toHaveBeenCalled();
      expect(owner.resolve).toHaveBeenCalledOnce();
      expect(pull).toHaveBeenCalledOnce();
      empty();
    },
  );
  it("does not let an aborted first frame occupy the only slot before the winner starts", async () => {
    const loser = setup();
    complete(0, { terminal_status: "aborted" });
    await drain();
    expect(getActiveStreamRouteCount()).toBe(0);
    const winner = setup({ primaryRequestId: "second", correlationIds: ["second"] });
    chunk(0, { request_id: "second", stream_id: "another" }, socket, "second");
    await drain();
    expect(winner.reject).not.toHaveBeenCalled();
    expect(pull).toHaveBeenCalledOnce();
    expect(cleanupPendingRequestsForAgentSocket(socket)).toBe(2);
    expect(loser.reject).toHaveBeenCalledOnce();
    empty();
  });
  it.each(["success", "duplicate", "chunk", "wrong id", "mixed"])(
    "rejects %s after an early abort without returning any rows",
    async (kind) => {
      const { reject, resolve } = setup();
      complete(0, { terminal_status: "aborted" });
      if (kind === "duplicate") complete(0, { terminal_status: "aborted" });
      if (kind === "chunk") chunk(0);
      if (kind === "success") response();
      else
        bridge.handleAgentRpcResponse(
          socket,
          encodePayloadFrame(
            {
              jsonrpc: "2.0",
              id: kind === "wrong id" ? "foreign" : ids.request_id,
              error: { code: -32105, message: "limit" },
              ...(kind === "mixed" ? { result: { rows: [{}] } } : {}),
            },
            { requestId: ids.request_id },
          ),
        );
      await drain();
      expect(reject).toHaveBeenCalledOnce();
      expect(resolve).not.toHaveBeenCalled();
      expect(pull).not.toHaveBeenCalled();
      empty();
    },
  );
  it("reserves the negotiated concurrent stream slot until the response arrives", async () => {
    const owner = setup();
    chunk(0);
    complete(2);
    await drain();
    const other = setup({ primaryRequestId: "second", correlationIds: ["second"] });
    chunk(0, { request_id: "second", stream_id: "another" }, socket, "second");
    await drain();
    expect(other.reject).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 503, message: expect.stringContaining("capacity") }),
    );
    expect(countRestMaterializeStreamsInFlight()).toBe(1);
    response();
    await drain();
    expect(owner.resolve).toHaveBeenCalledOnce();
    empty();
  });
  it("merges a gzipped early columnar chunk with the opening rows, preserving BIGINT text", async () => {
    const { resolve } = setup();
    const value = "9007199254740993";
    bridge.handleAgentRpcChunk(
      socket,
      encodePayloadFrame(
        {
          ...ids,
          chunk_index: 0,
          rows: [],
          columnar: { row_count: 1, columns: [{ name: "n", type: "int64", values: [value] }] },
        },
        { requestId: ids.request_id, compressionThreshold: 1 },
      ),
    );
    complete(2);
    response();
    await drain();
    expect(resolve).toHaveBeenCalledWith(
      expect.objectContaining({
        result: { rows: [{ n: 0 }, { n: value }], total_rows: 2, row_count: 2 },
      }),
    );
    empty();
  });
});
