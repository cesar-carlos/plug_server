import { createRpcBridgeAgentInboundHandlers } from "../../../../../src/presentation/socket/hub/relay/rpc_bridge_agent_inbound";
import {
  getRelayIdempotencyMap,
  setRelayIdempotencyEntry,
} from "../../../../../src/presentation/socket/hub/registries/relay_idempotency_store";
import { resetBridgeCommandReplayGuard } from "../../../../../src/application/agent_commands/bridge_command_replay_guard";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../../../../../src/application/services/socket_audit.service", () => ({
  recordSocketAuditEvent: async () => undefined,
}));
import { SQL_OPERATION_TRANSPORT } from "../../../../../src/shared/constants/sql_operation_transport";
import { extractSqlStatementTimeoutMs } from "../../../../../src/application/agent_commands/command_transformers";
import { assertCommandTransport } from "../../../../../src/application/agent_commands/command_transport_guard";
import {
  agentCommandBodySchema,
  bridgeCommandSchema,
  bridgeSingleCommandSchema,
} from "../../../../../src/shared/validators/agent_command";
import { createDispatchRpcCommandToAgent } from "../../../../../src/presentation/socket/hub/relay/rpc_bridge_dispatch_command";
import { createRpcBridgeRelayDispatch } from "../../../../../src/presentation/socket/hub/relay/rpc_bridge_dispatch_relay";
import { cleanupPendingRequestsForAgentSocket } from "../../../../../src/presentation/socket/hub/relay/rpc_bridge_lifecycle";
import { agentRegistry } from "../../../../../src/presentation/socket/hub/registries/agent_registry";
import { conversationRegistry } from "../../../../../src/presentation/socket/hub/registries/conversation_registry";
import {
  getRestPendingRequestByCorrelationId,
  resetRestPendingRequestsStore,
} from "../../../../../src/presentation/socket/hub/registries/rest_pending_requests";
import {
  resetRelayRequestRegistry,
  getRelayRequestRoute,
} from "../../../../../src/presentation/socket/hub/registries/relay_request_registry";
import { resetRestAgentDispatchQueue } from "../../../../../src/presentation/socket/hub/relay/rest_agent_dispatch_queue";
import { resetRelayIdempotencyStore } from "../../../../../src/presentation/socket/hub/registries/relay_idempotency_store";
import { resetRelayStreamFlowState } from "../../../../../src/presentation/socket/hub/relay/relay_stream_flow_state";
import { resetRelayOutboundQueueState } from "../../../../../src/presentation/socket/hub/relay/relay_outbound_queue";
import { serviceUnavailable } from "../../../../../src/shared/errors/http_errors";
import {
  decodePayloadFrame,
  encodePayloadFrame,
} from "../../../../../src/shared/utils/payload_frame";
import { isAckRetryEligibleCommand } from "../../../../../src/presentation/socket/hub/relay/rpc_bridge_command_helpers";
import { overrideEnv } from "../../../../helpers/override_env";
import { env } from "../../../../../src/shared/config/env";

const reference = {
  contractVersion: 1,
  operationId: "11111111-1111-4111-8111-111111111111",
  fingerprint: "a".repeat(64),
  sourcePhysicalId: "b".repeat(64),
  database: "fixture",
  client_token: "token",
};
const command = (
  method = "sql.operation.execute",
): ReturnType<typeof bridgeSingleCommandSchema.parse> =>
  bridgeSingleCommandSchema.parse({
    id: "operation",
    method,
    params:
      method === "sql.operation.execute"
        ? {
            ...reference,
            timeoutMs: 1000,
            maxAffectedRows: 1,
            steps: [
              {
                id: "write",
                effect: "update",
                sql: "UPDATE fixture SET value=:value WHERE id=:id",
                params: {},
                outputs: {},
                affectedRows: { min: 1, max: 1 },
              },
            ],
          }
        : reference,
  });
const register = (
  sqlOperations: unknown,
  socketId = "socket",
  structural: Record<string, unknown> = {},
): void => {
  agentRegistry.registerAgentSession({
    agentId: "agent",
    socketId,
    userId: "user",
    policy: "legacy_silent_takeover",
    isPeerConnected: () => false,
    capabilities: {
      protocols: ["jsonrpc-v2"],
      encodings: ["json"],
      compressions: ["none"],
      extensions: { sqlOperations, ...structural },
    },
  });
  agentRegistry.touch("agent", { markProtocolReady: true, socketId });
};
const relay = (
  emit = vi.fn(),
  consumer = vi.fn(),
): {
  emit: typeof emit;
  consumer: typeof consumer;
  dispatch: ReturnType<typeof createRpcBridgeRelayDispatch>["dispatchRelayRpcToAgent"];
} => {
  conversationRegistry.create({
    conversationId: "conversation",
    consumerSocketId: "consumer",
    agentSocketId: "socket",
    agentId: "agent",
  });
  return {
    emit,
    consumer,
    dispatch: createRpcBridgeRelayDispatch({
      hasRegisteredAgentSocketBridge: () => true,
      findAgentSocketById: () => ({ emit }),
      emitToConsumer: consumer,
      prepareAgentStreamPull: () => {
        throw new Error("Operations cannot stream");
      },
    }).dispatchRelayRpcToAgent,
  };
};
const ackConfig = [
  env.socketAgentAckRetryEnabled,
  env.socketAgentAckTimeoutMs,
  env.socketAgentAckMaxRetries,
] as const;
afterEach(() => {
  resetBridgeCommandReplayGuard();
  agentRegistry.clear();
  conversationRegistry.clear();
  resetRestPendingRequestsStore();
  resetRestAgentDispatchQueue(serviceUnavailable("test reset"));
  resetRelayRequestRegistry();
  resetRelayIdempotencyStore();
  resetRelayStreamFlowState();
  resetRelayOutboundQueueState();
  overrideEnv("socketAgentAckRetryEnabled", ackConfig[0]);
  overrideEnv("socketAgentAckTimeoutMs", ackConfig[1]);
  overrideEnv("socketAgentAckMaxRetries", ackConfig[2]);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("SQL operation bridge negotiation and transport", () => {
  const readInputs = [
    {
      extension: "sqlReadOnly",
      input: {
        id: "read",
        method: "sql.execute",
        params: {
          sql: "SELECT id FROM fixture",
          client_token: "fixture",
          database: "fixture",
          options: { read_only: true },
        },
      },
    },
    {
      extension: "sqlDescribeQuery",
      input: {
        id: "describe",
        method: "sql.describeQuery",
        params: {
          sql: "SELECT id FROM fixture",
          client_token: "fixture",
          contractVersion: 1,
          database: "fixture",
        },
      },
    },
  ];
  it.each(readInputs)(
    "requires exact live $extension across REST, agents:command and relay",
    async ({ extension, input }) => {
      const item = bridgeSingleCommandSchema.parse(input);
      expect(isAckRetryEligibleCommand(item)).toBe(false);
      const other = extension === "sqlReadOnly" ? "sqlDescribeQuery" : "sqlReadOnly";
      for (const version of [undefined, false, true, "1", 2]) {
        expect(() =>
          assertCommandTransport(item, { extensions: { [extension]: version, [other]: 1 } }),
        ).toThrow(
          expect.objectContaining({
            code: "CAPABILITY_UNAVAILABLE",
            details: expect.objectContaining({ retryable: false }),
          }),
        );
      }
      register(undefined);
      const emit = vi.fn();
      const dispatch = createDispatchRpcCommandToAgent({
        hasRegisteredAgentSocketBridge: () => true,
        findAgentSocketById: () => ({ emit }),
      });
      await expect(dispatch({ agentId: "agent", command: item })).rejects.toMatchObject({
        code: "CAPABILITY_UNAVAILABLE",
      });
      await expect(
        relay(emit).dispatch({
          conversationId: "conversation",
          consumerSocketId: "consumer",
          rawFramePayload: encodePayloadFrame(input),
        }),
      ).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
      register(undefined, "socket", { [extension]: 1 });
      assertCommandTransport(item, agentRegistry.getCapabilitiesByAgentId("agent"));
      const pending = dispatch({ agentId: "agent", command: item });
      register(undefined);
      await expect(pending).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
      expect(emit).not.toHaveBeenCalled();
    },
  );
  it.each(readInputs)("rejects ambiguous or uncorrelated $extension requests", ({ input }) => {
    expect(bridgeCommandSchema.safeParse(input).success).toBe(true);
    for (const invalid of [
      [input],
      { ...input, id: null },
      { ...input, id: undefined },
      { ...input, id: " " },
      ...[
        { client_token: undefined },
        { client_token: " " },
        { auth: "second" },
        { database: undefined },
        { database: "foo;bar" },
        { idempotency_key: "skip" },
        { sql: " " },
        { sql: "x".repeat(1048577) },
      ].map((p) => ({ ...input, params: { ...input.params, ...p } })),
    ])
      expect(bridgeCommandSchema.safeParse(invalid).success).toBe(false);
  });
  it("keeps legacy execute unchanged and restricts opt-in options", () => {
    const input = readInputs[0]!.input;
    const legacy = bridgeSingleCommandSchema.parse({
      method: "sql.execute",
      params: { sql: "SELECT 1" },
    });
    assertCommandTransport(legacy, null);
    expect(legacy.params).toEqual({ sql: "SELECT 1" });
    for (const marker of [{ readOnly: true }, { read_only: true }]) {
      expect(
        agentCommandBodySchema.safeParse({ agentId: "fixture", command: legacy, ...marker })
          .success,
      ).toBe(false);
      expect(bridgeCommandSchema.safeParse({ ...legacy, ...marker }).success).toBe(false);
      expect(
        bridgeCommandSchema.safeParse({ ...legacy, params: { ...legacy.params, ...marker } })
          .success,
      ).toBe(false);
    }
    for (const options of [
      { read_only: false },
      { read_only: "true" },
      { read_only: true, multi_result: true },
      { read_only: true, prefer_db_streaming: true },
    ]) {
      expect(
        bridgeCommandSchema.safeParse({ ...input, params: { ...input.params, options } }).success,
      ).toBe(false);
    }
  });
  it.each(readInputs)(
    "retains the source identity requirement for $extension",
    ({ extension, input }) => {
      const expectedSource = { version: 1, dialect: "postgres", identityHash: "a".repeat(64) };
      const item = bridgeSingleCommandSchema.parse({
        ...input,
        params: { ...input.params, expectedSource },
      });
      expect(() => assertCommandTransport(item, { extensions: { [extension]: 1 } })).toThrow(
        expect.objectContaining({
          details: expect.objectContaining({ capability: "sourceIdentity v1" }),
        }),
      );
      assertCommandTransport(item, { extensions: { [extension]: 1, sourceIdentity: 1 } });
      expect(item.params).toMatchObject({ expectedSource });
    },
  );
  it.each(readInputs)(
    "does not serve or replace a cached frame when $extension needs live authorization",
    async ({ input, extension }) => {
      register(undefined, "socket", { [extension]: 1 });
      const r = relay();
      const cached = {
        requestId: "stale",
        expiresAtMs: Date.now() + 60000,
        responseFrame: encodePayloadFrame({ result: { rows: [{}] } }),
      };
      setRelayIdempotencyEntry("conversation", input.id, cached);
      const receipt = await r.dispatch({
        conversationId: "conversation",
        consumerSocketId: "consumer",
        rawFramePayload: encodePayloadFrame(input),
      });
      expect(r.emit).toHaveBeenCalledTimes(1);
      const sent = decodePayloadFrame(r.emit.mock.calls[0]![1]);
      expect(sent.ok && sent.value.data).toMatchObject({
        method: input.method,
        params: input.params,
      });
      const h = createRpcBridgeAgentInboundHandlers({
        emitToConsumer: r.consumer,
        emitRpcStreamPullForRoute: vi.fn(),
      });
      const column_metadata = [
        {
          name: "id",
          ordinal: 1,
          odbc_type: 4,
          type_system: "odbc",
          nullable: false,
          precision: 10,
          scale: 0,
          size: 4,
          native_type: "int",
        },
      ];
      const result =
        extension === "sqlReadOnly"
          ? { column_metadata, rows: [], row_count: 0, truncated: false }
          : { column_metadata, contractVersion: 1 };
      h.handleAgentRpcResponse(
        "socket",
        encodePayloadFrame(
          { jsonrpc: "2.0", id: receipt.requestId, result },
          { requestId: receipt.requestId },
        ),
      );
      await vi.waitFor(() => expect(r.consumer).toHaveBeenCalledTimes(1));
      const response = decodePayloadFrame(r.consumer.mock.calls[0]![2]);
      expect(response.ok && response.value.data).toMatchObject({ result });
      expect(getRelayIdempotencyMap("conversation")?.get(input.id)).toEqual(cached);
      h.resetInboundState();
    },
  );
  it("blocks data-bearing describe frames before REST delivery", async () => {
    register(undefined, "socket", { sqlDescribeQuery: 1 });
    const h = createRpcBridgeAgentInboundHandlers({
      emitToConsumer: vi.fn(),
      emitRpcStreamPullForRoute: vi.fn(),
    });
    const input = bridgeSingleCommandSchema.parse(readInputs[1]!.input);
    const emit = vi.fn(() =>
      h.handleAgentRpcResponse(
        "socket",
        encodePayloadFrame(
          {
            jsonrpc: "2.0",
            id: "describe",
            result: {
              contractVersion: 1,
              column_metadata: [{ name: "id", ordinal: 1 }],
              rows: [{ id: 1 }],
            },
          },
          { requestId: "describe" },
        ),
      ),
    );
    const dispatch = createDispatchRpcCommandToAgent({
      hasRegisteredAgentSocketBridge: () => true,
      findAgentSocketById: () => ({ emit }),
    });
    await expect(dispatch({ agentId: "agent", command: input })).rejects.toThrow(
      "Invalid guarded SQL response",
    );
    expect(emit).toHaveBeenCalledTimes(1);
    h.resetInboundState();
  });
  const structural = { sourceIdentity: 1, sourceSchema: 1, sourceConstraints: 1 };
  const structuralCommand = (): ReturnType<typeof bridgeSingleCommandSchema.parse> =>
    bridgeSingleCommandSchema.parse({
      ...command(),
      params: {
        ...command().params,
        expectedSource: { version: 1, dialect: "postgres", identityHash: "a".repeat(64) },
        expectedStructure: {
          version: 1,
          resources: [
            {
              resource: { schema: "public", name: "fixture", type: "table" },
              columns: [{ name: "id", nativeType: "int4", nullable: false, size: 32, scale: 0 }],
            },
          ],
        },
      },
    });
  it("refuses structural operations in REST and relay before emission on old peers", async () => {
    const old = { ...SQL_OPERATION_TRANSPORT, structureGuard: undefined };
    register(old, "socket", structural);
    const emit = vi.fn();
    const dispatch = createDispatchRpcCommandToAgent({
      hasRegisteredAgentSocketBridge: () => true,
      findAgentSocketById: () => ({ emit }),
    });
    for (const input of [structuralCommand(), [structuralCommand()]])
      await expect(dispatch({ agentId: "agent", command: input })).rejects.toMatchObject({
        code: "CAPABILITY_UNAVAILABLE",
      });
    await expect(
      relay(emit).dispatch({
        conversationId: "conversation",
        consumerSocketId: "consumer",
        rawFramePayload: encodePayloadFrame(structuralCommand()),
      }),
    ).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
    expect(emit).not.toHaveBeenCalled();
  });
  it("preserves the structural plan exactly and rechecks the guard after async encoding", async () => {
    register(SQL_OPERATION_TRANSPORT, "socket", structural);
    const input = structuralCommand();
    const response = { jsonrpc: "2.0", id: input.id, result: { state: "cancelada" } };
    const emit = vi.fn((_event: string, wire: unknown) => {
      const decoded = decodePayloadFrame(wire);
      expect(decoded.ok).toBe(true);
      if (decoded.ok) expect(decoded.value.data).toMatchObject(input);
      getRestPendingRequestByCorrelationId("operation")!.resolve(response);
    });
    const dispatch = createDispatchRpcCommandToAgent({
      hasRegisteredAgentSocketBridge: () => true,
      findAgentSocketById: () => ({ emit }),
    });
    expect(await dispatch({ agentId: "agent", command: input })).toMatchObject({ response });
    expect(emit).toHaveBeenCalledTimes(1);
    emit.mockClear();
    const pending = dispatch({ agentId: "agent", command: { ...input, id: "new-operation" } });
    register({ ...SQL_OPERATION_TRANSPORT, structureGuard: undefined }, "socket", structural);
    await expect(pending).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
    expect(emit).not.toHaveBeenCalled();
  });
  it.each(["sql.operation.execute", "sql.operation.get", "sql.operation.cancel"])(
    "refuses %s in REST, mixed batches and relay when agent is old",
    async (method) => {
      register(undefined);
      const emit = vi.fn();
      const dispatch = createDispatchRpcCommandToAgent({
        hasRegisteredAgentSocketBridge: () => true,
        findAgentSocketById: () => ({ emit }),
      });
      for (const input of [
        command(method),
        [
          bridgeSingleCommandSchema.parse({ method: "agent.getHealth", id: "read", params: {} }),
          command(method),
        ],
      ]) {
        await expect(dispatch({ agentId: "agent", command: input })).rejects.toMatchObject({
          code: "CAPABILITY_UNAVAILABLE",
          details: { retryable: false },
        });
      }
      const r = relay(emit);
      await expect(
        r.dispatch({
          conversationId: "conversation",
          consumerSocketId: "consumer",
          rawFramePayload: encodePayloadFrame(command(method)),
        }),
      ).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
      expect(emit).not.toHaveBeenCalled();
    },
  );

  it.each(["sql.operation.execute", "sql.operation.get", "sql.operation.cancel"])(
    "preserves %s payload and receipts without enabling acknowledgement retries",
    async (method) => {
      register(SQL_OPERATION_TRANSPORT);
      const input = command(method);
      expect(isAckRetryEligibleCommand(input)).toBe(false);
      expect(isAckRetryEligibleCommand([input])).toBe(false);
      const response = {
        jsonrpc: "2.0",
        id: input.id,
        result: {
          operationId: reference.operationId,
          fingerprint: reference.fingerprint,
          executionId: "execution",
          state: "resultado_desconhecido",
          directlyAffectedRows: null,
          updatedAt: "2026-10-10T10:00:00.000Z",
        },
      };
      const emit = vi.fn((_event: string, wire: unknown) => {
        const decoded = decodePayloadFrame(wire);
        expect(decoded.ok).toBe(true);
        if (decoded.ok) expect(decoded.value.data).toMatchObject(input);
        getRestPendingRequestByCorrelationId("operation")!.resolve(response);
      });
      const dispatch = createDispatchRpcCommandToAgent({
        hasRegisteredAgentSocketBridge: () => true,
        findAgentSocketById: () => ({ emit }),
      });
      expect(await dispatch({ agentId: "agent", command: input })).toMatchObject({ response });
      expect(emit).toHaveBeenCalledTimes(1);
    },
  );

  const verifiedRead = (id: string): ReturnType<typeof bridgeSingleCommandSchema.parse> =>
    bridgeSingleCommandSchema.parse({
      id,
      method: "sql.execute",
      params: {
        database: "fixture",
        client_token: "test-only",
        sql: "SELECT id FROM fixture",
        expectedSource: { version: 1, dialect: "postgres", identityHash: "a".repeat(64) },
      },
    });
  it("rechecks batchSupport on the live session after asynchronous encoding", async () => {
    register(undefined, "socket", { ...structural, batchSupport: true });
    const emit = vi.fn();
    const dispatch = createDispatchRpcCommandToAgent({
      hasRegisteredAgentSocketBridge: () => true,
      findAgentSocketById: () => ({ emit }),
    });
    const pending = dispatch({
      agentId: "agent",
      command: [verifiedRead("one"), verifiedRead("two")],
    });
    register(undefined, "socket", { ...structural, batchSupport: false });
    await expect(pending).rejects.toMatchObject({
      code: "CAPABILITY_UNAVAILABLE",
      details: { capability: "batchSupport", retryable: false },
    });
    expect(emit).not.toHaveBeenCalled();
  });
  it.each([
    { method: "verified SELECT", input: verifiedRead("one") },
    { method: "verified SELECT batch", input: [verifiedRead("one"), verifiedRead("two")] },
    {
      method: "agent.action.run",
      input: bridgeSingleCommandSchema.parse({
        id: "one",
        method: "agent.action.run",
        params: { action_id: "fixture", idempotency_key: "once", client_token: "test-only" },
      }),
    },
    {
      method: "agent.action.cancel",
      input: bridgeSingleCommandSchema.parse({
        id: "one",
        method: "agent.action.cancel",
        params: { execution_id: "fixture", client_token: "test-only" },
      }),
    },
    {
      method: "sql.cancel",
      input: bridgeSingleCommandSchema.parse({
        id: "one",
        method: "sql.cancel",
        params: { request_id: "fixture", client_token: "test-only" },
      }),
    },
  ])("does not re-emit $method after lost ACK", async ({ input }) => {
    vi.useFakeTimers();
    overrideEnv("socketAgentAckRetryEnabled", true);
    overrideEnv("socketAgentAckTimeoutMs", 1);
    overrideEnv("socketAgentAckMaxRetries", 3);
    register(undefined, "socket", { ...structural, batchSupport: true });
    const emit = vi.fn();
    const dispatch = createDispatchRpcCommandToAgent({
      hasRegisteredAgentSocketBridge: () => true,
      findAgentSocketById: () => ({ emit }),
    });
    const pending = dispatch({ agentId: "agent", command: input, timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(20);
    const response = {
      jsonrpc: "2.0",
      id: "one",
      result: { ok: true },
    };
    getRestPendingRequestByCorrelationId("one")!.resolve(
      Array.isArray(input) ? [response, { ...response, id: "two" }] : response,
    );
    await pending;
    expect(emit).toHaveBeenCalledTimes(1);
    expect(isAckRetryEligibleCommand(input)).toBe(false);
  });
  it("rejects plans above negotiated limits instead of silently clamping", async () => {
    register({ ...SQL_OPERATION_TRANSPORT, timeoutMs: 500 });
    const emit = vi.fn();
    const dispatch = createDispatchRpcCommandToAgent({
      hasRegisteredAgentSocketBridge: () => true,
      findAgentSocketById: () => ({ emit }),
    });
    await expect(dispatch({ agentId: "agent", command: command() })).rejects.toMatchObject({
      code: "SQL_OPERATION_NEGOTIATED_LIMIT",
    });
    expect(emit).not.toHaveBeenCalled();
  });

  it("rechecks the authenticated agent session after asynchronous encoding", async () => {
    register(SQL_OPERATION_TRANSPORT);
    const emit = vi.fn();
    const dispatch = createDispatchRpcCommandToAgent({
      hasRegisteredAgentSocketBridge: () => true,
      findAgentSocketById: () => ({ emit }),
    });
    const run = dispatch({ agentId: "agent", command: command() });
    register(undefined, "replacement");
    await expect(run).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
    expect(emit).not.toHaveBeenCalled();
  });

  it("reports unknown delivery after dispatch disconnect, never an automatic retry", async () => {
    register(SQL_OPERATION_TRANSPORT);
    const emit = vi.fn(() => cleanupPendingRequestsForAgentSocket("socket"));
    const dispatch = createDispatchRpcCommandToAgent({
      hasRegisteredAgentSocketBridge: () => true,
      findAgentSocketById: () => ({ emit }),
    });
    await expect(dispatch({ agentId: "agent", command: command() })).rejects.toMatchObject({
      code: "SQL_OPERATION_OUTCOME_UNKNOWN",
      details: { retryable: false, outcome_unknown: true },
    });
    expect(emit).toHaveBeenCalledTimes(1);
  });

  const protectedPlan = (
    method: string,
  ): {
    method: string;
    params: { protectedOperation: 1; steps: Array<Record<string, unknown>> };
  } => ({
    ...structuralCommand(),
    method,
    params: {
      ...structuralCommand().params,
      protectedOperation: 1,
      steps: [
        {
          id: "insert",
          sql: "  INSERT INTO fixture(id) VALUES (1)  ",
          effect: "insert",
          params: {},
          outputs: {},
          affectedRows: { min: 1, max: 1 },
        },
      ],
    },
  });
  it.each(["sql.bulkInsert", "sql.executeBatch"])(
    "strictly separates protected and legacy %s",
    (method) => {
      const plan = protectedPlan(method);
      const item = bridgeSingleCommandSchema.parse(plan);
      expect(item.params).toEqual(plan.params);
      expect(isAckRetryEligibleCommand(item)).toBe(false);
      expect(extractSqlStatementTimeoutMs(item)).toBe(1000);
      for (const id of [undefined, null, " "])
        expect(bridgeCommandSchema.safeParse({ ...plan, id }).success).toBe(false);
      expect(bridgeCommandSchema.safeParse([plan]).success).toBe(false);
      for (const patch of [
        { expectedSource: undefined },
        { protectedOperation: 2 },
        { protectedOperation: undefined },
        { commands: [{ sql: "SELECT 1" }] },
        { rows: [[1]] },
        { options: { transaction: false } },
      ]) {
        expect(
          bridgeCommandSchema.safeParse({ ...plan, params: { ...plan.params, ...patch } }).success,
        ).toBe(false);
      }
      expect(
        bridgeSingleCommandSchema.safeParse({
          ...plan,
          params: {
            ...plan.params,
            steps: [{ ...plan.params.steps[0], effect: "update", sql: "UPDATE fixture SET id=1" }],
          },
        }).success,
      ).toBe(method === "sql.executeBatch");
      const check = (sqlOperations: unknown): void =>
        assertCommandTransport(item, { extensions: { ...structural, sqlOperations } });
      expect(() => check(SQL_OPERATION_TRANSPORT)).not.toThrow();
      for (const patch of [
        { protectedBatch: undefined },
        { protectedBatch: true },
        { structureGuard: undefined },
        { durableJournal: false },
        { singleSourceTransaction: false },
        { automaticReplay: true },
        { timeoutMs: 1 },
      ]) {
        expect(() => check({ ...SQL_OPERATION_TRANSPORT, ...patch })).toThrow();
      }
      expect(() =>
        assertCommandTransport(item, {
          extensions: {
            ...structural,
            sourceIdentity: undefined,
            sqlOperations: SQL_OPERATION_TRANSPORT,
          },
        }),
      ).toThrow();
    },
  );

  it.each(["sql.bulkInsert", "sql.executeBatch"])(
    "blocks %s after downgrade and reports uncertain REST delivery only after emission",
    async (method) => {
      register(SQL_OPERATION_TRANSPORT, "socket", structural);
      const input = bridgeSingleCommandSchema.parse(protectedPlan(method));
      const emit = vi.fn(() => cleanupPendingRequestsForAgentSocket("replacement"));
      const dispatch = createDispatchRpcCommandToAgent({
        hasRegisteredAgentSocketBridge: () => true,
        findAgentSocketById: () => ({ emit }),
      });
      const pending = dispatch({ agentId: "agent", command: input });
      register(
        { ...SQL_OPERATION_TRANSPORT, protectedBatch: undefined },
        "replacement",
        structural,
      );
      await expect(pending).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
      await expect(dispatch({ agentId: "agent", command: input })).rejects.toMatchObject({
        code: "CAPABILITY_UNAVAILABLE",
      });
      expect(emit).not.toHaveBeenCalled();
      register(SQL_OPERATION_TRANSPORT, "replacement", structural);
      await expect(dispatch({ agentId: "agent", command: input })).rejects.toMatchObject({
        code: "SQL_OPERATION_OUTCOME_UNKNOWN",
        details: { retryable: false, outcome_unknown: true },
      });
      expect(emit).toHaveBeenCalledTimes(1);
    },
  );
  it.each(["sql.operation.execute", "sql.bulkInsert", "sql.executeBatch"])(
    "relay preserves %s and never resends an unacknowledged write on timeout",
    async (method) => {
      const input =
        method === "sql.operation.execute"
          ? command()
          : bridgeSingleCommandSchema.parse(protectedPlan(method));
      vi.useFakeTimers();
      overrideEnv("socketAgentAckRetryEnabled", true);
      overrideEnv("socketAgentAckTimeoutMs", 1);
      overrideEnv("socketAgentAckMaxRetries", 3);
      register(SQL_OPERATION_TRANSPORT, "socket", structural);
      const r = relay();
      const receipt = await r.dispatch({
        conversationId: "conversation",
        consumerSocketId: "consumer",
        rawFramePayload: encodePayloadFrame(input),
        timeoutMs: 10,
      });
      const wire = decodePayloadFrame(r.emit.mock.calls[0]![1]);
      expect(wire.ok).toBe(true);
      if (wire.ok)
        expect(wire.value.data).toMatchObject({ method: input.method, params: input.params });
      expect(getRelayRequestRoute(receipt.requestId)).toBeDefined();
      await vi.advanceTimersByTimeAsync(6000);
      expect(r.emit).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(r.consumer).toHaveBeenCalled());
      const error = decodePayloadFrame(r.consumer.mock.calls[0]![2]);
      expect(error.ok).toBe(true);
      if (error.ok)
        expect(error.value.data).toMatchObject({
          id: "operation",
          error: {
            data: {
              code: "SQL_OPERATION_OUTCOME_UNKNOWN",
              retryable: false,
              outcome_unknown: true,
            },
          },
        });
    },
  );
});
