import { afterEach, describe, expect, it, vi } from "vitest";
import { socketEvents } from "../../../../../src/shared/constants/socket_events";
import {
  decodePayloadFrame,
  encodePayloadFrame,
} from "../../../../../src/shared/utils/payload_frame";
import {
  countOpenStreamRoutesForAgent,
  resetActiveStreamRegistry,
} from "../../../../../src/presentation/socket/hub/registries/active_stream_registry";
import {
  getRelayRequestRoute,
  registerRelayRequestRoute,
  resetRelayRequestRegistry,
} from "../../../../../src/presentation/socket/hub/registries/relay_request_registry";
import { createRpcBridgeAgentInboundHandlers } from "../../../../../src/presentation/socket/hub/relay/rpc_bridge_agent_inbound";
import { createPrepareAgentStreamPull } from "../../../../../src/presentation/socket/hub/relay/rpc_bridge_stream_pull";
import { getAgentInboundSequencerMetricsSnapshot } from "../../../../../src/presentation/socket/hub/relay/agent_inbound_sequencer";
import { getRelayStreamTotalBufferedBytes } from "../../../../../src/presentation/socket/hub/relay/relay_stream_flow_state";

import { notifyConsumersForAgentRelayDisconnect } from "../../../../../src/presentation/socket/hub/relay/relay_agent_disconnect_notify";
import { resetRelayHubHealthAndMetrics } from "../../../../../src/presentation/socket/hub/relay/bridge_relay_health_metrics";

import {
  registerRestPendingRequest,
  resetRestPendingRequestsStore,
} from "../../../../../src/presentation/socket/hub/registries/rest_pending_requests";
const requestId = "hub";
const socket = "agent-socket";
const ids = { request_id: requestId, stream_id: "stream" };
const consumerSocketId = "consumer";
const outbound: { event: string; data: unknown }[] = [];
function emitToConsumer(_: string, event: string, payload: unknown): boolean {
  const result = decodePayloadFrame(payload);
  if (!result.ok) throw result.error;
  outbound.push({ event, data: result.value.data });
  return true;
}
const bridge = createRpcBridgeAgentInboundHandlers({
  emitToConsumer,
  emitRpcStreamPullForRoute: vi.fn(),
});
const pull = createPrepareAgentStreamPull({
  emitToConsumer,
  hasRegisteredAgentSocketBridge: () => true,
  findAgentSocketById: () => ({ emit: vi.fn() }),
});
function setup(): void {
  registerRelayRequestRoute({
    requestId,
    agentSocketId: socket,
    agentId: "agent",
    consumerSocketId,
    conversationId: "conversation",
    timeoutHandle: setTimeout(() => undefined, 10000),
    createdAtMs: Date.now(),
    jsonRpcMethod: "sql.execute",
    clientRequestId: "client",
    clientRequestIdEcho: true,
    dispatched: true,
  });
}
function chunk(index: number, sender = socket): void {
  bridge.handleAgentRpcChunk(
    sender,
    encodePayloadFrame({ ...ids, chunk_index: index, rows: [{ n: index }] }, { requestId }),
  );
}
function complete(total_rows: number): void {
  bridge.handleAgentRpcComplete(socket, encodePayloadFrame({ ...ids, total_rows }, { requestId }));
}
function response(
  body: Record<string, unknown> = { result: { stream_id: ids.stream_id, rows: [] } },
): void {
  bridge.handleAgentRpcResponse(
    socket,
    encodePayloadFrame({ jsonrpc: "2.0", id: "client", ...body }, { requestId }),
  );
}
async function drain(): Promise<void> {
  await vi.waitFor(() => expect(getAgentInboundSequencerMetricsSnapshot().pendingJobs).toBe(0), {
    interval: 2,
  });
}
afterEach(() => {
  resetRelayHubHealthAndMetrics();
  resetRestPendingRequestsStore();
  resetActiveStreamRegistry();
  resetRelayRequestRegistry();
  bridge.resetInboundState();
  outbound.length = 0;
});
describe("automatic SQL streams over relay", () => {
  it.each([true, false])(
    "delivers each row once under consumer credits with completion before response = %s",
    async (early) => {
      setup();
      chunk(0, "foreign");
      chunk(0);
      if (early) {
        chunk(1);
        complete(2);
      }
      await drain();
      expect(outbound).toEqual([]);
      expect(() => pull({ requestId, consumerSocketId })).toThrow();
      response();
      if (!early) {
        chunk(1);
        complete(2);
      }
      await drain();
      await vi.waitFor(() => expect(outbound).toHaveLength(1));
      expect(outbound[0]).toMatchObject({
        event: socketEvents.relayRpcResponse,
        data: { id: "client", result: { stream_id: "stream" } },
      });
      for (let i = 0; i < 2; i++) {
        pull({ requestId, consumerSocketId, windowSize: 1 }).execute();
        await vi.waitFor(() =>
          expect(outbound[i + 1]).toMatchObject({
            event: socketEvents.relayRpcChunk,
            data: { ...ids, chunk_index: i, rows: [{ n: i }] },
          }),
        );
      }
      await vi.waitFor(() =>
        expect(outbound[3]).toMatchObject({
          event: socketEvents.relayRpcComplete,
          data: { ...ids, total_rows: 2 },
        }),
      );
      expect(outbound).toHaveLength(4);
      expect(getRelayRequestRoute(requestId)).toBeUndefined();
      expect(getRelayStreamTotalBufferedBytes()).toBe(0);
      expect(countOpenStreamRoutesForAgent(socket)).toBe(0);
    },
  );
  it("never associates an echoed client ID with a different pending REST request", async () => {
    setup();
    const resolve = vi.fn();
    const reject = vi.fn();
    registerRestPendingRequest({
      primaryRequestId: "client",
      correlationIds: ["client"],
      socketId: socket,
      agentId: "agent",
      createdAtMs: Date.now(),
      resolve,
      reject,
      dispatched: true,
      acked: false,
      restStreamAggregate: true,
      jsonRpcMethod: "sql.execute",
      timeoutHandle: setTimeout(() => undefined, 10000),
    });
    complete(0);
    response();
    await drain();
    expect(reject).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(outbound.map((x) => x.event)).toEqual([
        socketEvents.relayRpcResponse,
        socketEvents.relayRpcComplete,
      ]),
    );
  });
  it("rejects a second opening response for an occupied stream without losing the first", async () => {
    setup();
    chunk(0);
    await drain();
    registerRelayRequestRoute({
      requestId: "second",
      agentSocketId: socket,
      agentId: "agent",
      consumerSocketId,
      conversationId: "other",
      timeoutHandle: setTimeout(() => undefined, 10000),
      createdAtMs: Date.now(),
      jsonRpcMethod: "sql.execute",
      dispatched: true,
    });
    bridge.handleAgentRpcResponse(
      socket,
      encodePayloadFrame(
        { jsonrpc: "2.0", id: "second", result: { stream_id: ids.stream_id, rows: [] } },
        { requestId: "second" },
      ),
    );
    await drain();
    await vi.waitFor(() =>
      expect(outbound[0]).toMatchObject({
        event: socketEvents.relayRpcResponse,
        data: { id: "second", error: { data: { retryable: false } } },
      }),
    );
    expect(getRelayRequestRoute("second")).toBeUndefined();
    expect(countOpenStreamRoutesForAgent(socket)).toBe(1);
    expect(getRelayStreamTotalBufferedBytes()).toBeGreaterThan(0);
  });
  it("keeps the response first even for a zero-row completion", async () => {
    setup();
    complete(0);
    response();
    await drain();
    await vi.waitFor(() =>
      expect(outbound.map((x) => x.event)).toEqual([
        socketEvents.relayRpcResponse,
        socketEvents.relayRpcComplete,
      ]),
    );
    expect(getRelayRequestRoute(requestId)).toBeUndefined();
  });
  it("rejects a mismatched stream without exposing provisional rows", async () => {
    setup();
    chunk(0);
    response({ result: { stream_id: "other", rows: [] } });
    await drain();
    await vi.waitFor(() =>
      expect(outbound[0]).toMatchObject({
        event: socketEvents.relayRpcResponse,
        data: { id: "client", error: expect.any(Object) },
      }),
    );
    expect(getRelayStreamTotalBufferedBytes()).toBe(0);
    expect(getRelayRequestRoute(requestId)).toBeUndefined();
  });
  it("responds with a correlated error on disconnect before the stream opens", async () => {
    setup();
    chunk(0);
    await drain();
    notifyConsumersForAgentRelayDisconnect(socket, emitToConsumer);
    await vi.waitFor(() =>
      expect(outbound[0]).toMatchObject({
        event: socketEvents.relayRpcResponse,
        data: { id: "client", error: { data: { code: "AGENT_DISCONNECTED" } } },
      }),
    );
    expect(getRelayStreamTotalBufferedBytes()).toBe(0);
    expect(countOpenStreamRoutesForAgent(socket)).toBe(0);
    expect(getRelayRequestRoute(requestId)).toBeUndefined();
  });
  it("rejects a gap in the provisional stream before sending a successful response", async () => {
    setup();
    chunk(0);
    chunk(2);
    response();
    await drain();
    await vi.waitFor(() =>
      expect(outbound[0]).toMatchObject({
        event: socketEvents.relayRpcResponse,
        data: { id: "client", error: { data: { retryable: false } } },
      }),
    );
    expect(getRelayStreamTotalBufferedBytes()).toBe(0);
    expect(countOpenStreamRoutesForAgent(socket)).toBe(0);
  });
  it("discards an invalid first frame before dispatch without reserving capacity", async () => {
    setup();
    const route = getRelayRequestRoute(requestId);
    if (!route) throw new Error("missing test route");
    route.dispatched = false;
    chunk(0);
    complete(1);
    await drain();
    expect(outbound).toEqual([]);
    expect(getRelayStreamTotalBufferedBytes()).toBe(0);
    expect(countOpenStreamRoutesForAgent(socket)).toBe(0);
  });
  it("preserves a correlated SQL error and discards provisional rows", async () => {
    setup();
    chunk(0);
    await drain();
    expect(getRelayStreamTotalBufferedBytes()).toBeGreaterThan(0);
    const error = { code: -32102, message: "query failed" };
    response({ error });
    await vi.waitFor(() =>
      expect(outbound).toEqual([
        { event: socketEvents.relayRpcResponse, data: { jsonrpc: "2.0", id: "client", error } },
      ]),
    );
    expect(getRelayStreamTotalBufferedBytes()).toBe(0);
    expect(countOpenStreamRoutesForAgent(socket)).toBe(0);
  });
});
