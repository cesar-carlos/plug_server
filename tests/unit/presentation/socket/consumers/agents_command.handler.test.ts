import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  AgentResponseInterruptedError,
  AgentDisconnectedBeforeDispatchError,
} from "../../../../../src/shared/errors/agent_disconnected_before_dispatch.error";
import { AppError } from "../../../../../src/shared/errors/app_error";
import { buildLegacySocketAppErrorPayload } from "../../../../../src/shared/constants/socket_app_error";
import { socketEvents } from "../../../../../src/shared/constants/socket_events";
import {
  decodePayloadFrame,
  encodePayloadFrame,
  isPayloadFrameEnvelope,
} from "../../../../../src/shared/utils/payload_frame";

vi.mock("../../../../../src/application/agent_commands/execute_authorized_agent_command", () => ({
  executeAuthorizedAgentCommand: vi.fn(),
}));

vi.mock("../../../../../src/application/services/bridge_latency_trace_builder", () => ({
  createBridgeLatencyTraceIfSampled: vi.fn(),
  createBridgeLatencyTraceForRequest: vi.fn(),
  BRIDGE_LATENCY_PHASES_SCHEMA_VERSION: 1,
}));

vi.mock(
  "../../../../../src/presentation/socket/hub/rate_limits/agents_command_socket_rate_limiter",
  () => ({
    allowAgentsCommandSocketAsync: vi.fn(),
    estimateAgentsCommandRateLimitCost: vi.fn(() => 1),
  }),
);

vi.mock("../../../../../src/presentation/socket/consumers/consumer_socket_guard", () => ({
  assertConsumerSocketAgentAccess: vi.fn(),
}));

vi.mock("../../../../../src/presentation/socket/consumers/per_socket_inflight_gate", () => ({
  tryAcquireSocketInflightSlot: vi.fn(() => true),
  releaseSocketInflightSlot: vi.fn(),
}));

vi.mock("../../../../../src/shared/metrics/socket_consumer.metrics", () => ({
  noteSocketErrorRetryAfterMsPropagated: vi.fn(),
  noteAgentsCommandRetryAfterSecondsPropagated: vi.fn(),
  noteServerTimingsOptIn: vi.fn(),
}));

import { executeAuthorizedAgentCommand } from "../../../../../src/application/agent_commands/execute_authorized_agent_command";
import {
  createBridgeLatencyTraceForRequest,
  createBridgeLatencyTraceIfSampled,
} from "../../../../../src/application/services/bridge_latency_trace_builder";
import {
  handleAgentsCommand,
  rejectOverloadedCommand,
} from "../../../../../src/presentation/socket/consumers/agents_command.handler";
import { ConsumerPreparationCoordinator } from "../../../../../src/presentation/socket/hub/scheduling/consumer_preparation_coordinator";
import { allowAgentsCommandSocketAsync } from "../../../../../src/presentation/socket/hub/rate_limits/agents_command_socket_rate_limiter";
import { assertConsumerSocketAgentAccess } from "../../../../../src/presentation/socket/consumers/consumer_socket_guard";
import {
  releaseSocketInflightSlot,
  tryAcquireSocketInflightSlot,
} from "../../../../../src/presentation/socket/consumers/per_socket_inflight_gate";
import { noteServerTimingsOptIn } from "../../../../../src/shared/metrics/socket_consumer.metrics";

const mockedExecuteAuthorizedAgentCommand = vi.mocked(executeAuthorizedAgentCommand);
const mockedCreateBridgeLatencyTraceIfSampled = vi.mocked(createBridgeLatencyTraceIfSampled);
const mockedCreateBridgeLatencyTraceForRequest = vi.mocked(createBridgeLatencyTraceForRequest);
const mockedAllowAgentsCommandSocket = vi.mocked(allowAgentsCommandSocketAsync);
const mockedAssertConsumerSocketAgentAccess = vi.mocked(assertConsumerSocketAgentAccess);
const mockedTryAcquire = vi.mocked(tryAcquireSocketInflightSlot);
const mockedReleaseInflight = vi.mocked(releaseSocketInflightSlot);

const buildSocket = () =>
  ({
    id: "consumer-socket-1",
    connected: true,
    data: {
      user: {
        sub: "user-1",
        principal_type: "user",
        role: "user",
      },
    },
    emit: vi.fn(),
  }) as const;

const expectAgentsCommandResponse = (
  emitMock: ReturnType<typeof vi.fn>,
  logical: Record<string, unknown>,
): void => {
  expect(emitMock).toHaveBeenCalledWith(socketEvents.agentsCommandResponse, expect.anything());
  const wirePayload = emitMock.mock.calls.find(
    (call) => call[0] === socketEvents.agentsCommandResponse,
  )?.[1];
  expect(wirePayload).toBeDefined();
  expect(isPayloadFrameEnvelope(wirePayload)).toBe(true);
  const decoded = decodePayloadFrame(wirePayload);
  expect(decoded.ok).toBe(true);
  if (decoded.ok) {
    expect(decoded.value.data).toMatchObject(logical);
  }
};

const validPayload = {
  agentId: "agent-1",
  command: {
    jsonrpc: "2.0",
    id: "req-1",
    method: "sql.execute",
    params: {
      sql: "SELECT 1",
    },
  },
};

describe("handleAgentsCommand", () => {
  it("queues saturated malformed commands without early rejection or quota charge", async () => {
    const preparation = new ConsumerPreparationCoordinator({ perSocket: 1, perHub: 1 });
    let release!: () => void;
    const blocker = preparation.run(
      "other",
      null,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await Promise.resolve();
    const socket = buildSocket();
    const queued = handleAgentsCommand(
      socket as never,
      { agentId: "agent-1", command: { id: "invalid" } },
      preparation,
    );
    await Promise.resolve();
    expect(socket.emit).not.toHaveBeenCalled();
    expect(mockedAllowAgentsCommandSocket).not.toHaveBeenCalled();
    release();
    await blocker;
    await queued;
    expectAgentsCommandResponse(socket.emit, {
      success: false,
      requestId: "invalid",
      error: { code: "VALIDATION_ERROR" },
    });
    expect(mockedAllowAgentsCommandSocket).not.toHaveBeenCalled();
    expect(mockedTryAcquire).not.toHaveBeenCalled();
  });

  it("frees preparation while an agent response is still pending", async () => {
    const preparation = new ConsumerPreparationCoordinator({ perSocket: 1, perHub: 1 });
    let release!: () => void;
    mockedExecuteAuthorizedAgentCommand.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              requestId: "req-1",
              response: { type: "single", success: true, item: { id: "req-1", result: {} } },
            });
        }),
    );
    const socket = buildSocket();
    const pending = handleAgentsCommand(socket as never, validPayload, preparation);
    await vi.waitFor(() => expect(mockedExecuteAuthorizedAgentCommand).toHaveBeenCalled());
    expect(preparation.getMetrics().active).toBe(0);
    await preparation.close();
    expect(socket.emit).not.toHaveBeenCalled();
    release();
    await pending;
  });

  it("does not dispatch queued preparation after consumer disconnect", async () => {
    const preparation = new ConsumerPreparationCoordinator({ perSocket: 1, perHub: 1 });
    let release!: () => void;
    const blocker = preparation.run(
      "other",
      null,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await Promise.resolve();
    const socket = buildSocket();
    const pending = handleAgentsCommand(socket as never, validPayload, preparation);
    preparation.cancelSocket(socket.id);
    await pending;
    expect(mockedTryAcquire).not.toHaveBeenCalled();
    expect(mockedAllowAgentsCommandSocket).not.toHaveBeenCalled();
    expect(socket.emit).not.toHaveBeenCalled();
    release();
    await blocker;
  });
  beforeEach(() => {
    mockedExecuteAuthorizedAgentCommand.mockReset();
    mockedCreateBridgeLatencyTraceIfSampled.mockReset();
    mockedCreateBridgeLatencyTraceForRequest.mockReset();
    mockedAllowAgentsCommandSocket.mockReset();
    mockedAssertConsumerSocketAgentAccess.mockReset();
    mockedTryAcquire.mockReset();
    mockedReleaseInflight.mockReset();

    mockedTryAcquire.mockReturnValue(true);

    mockedAllowAgentsCommandSocket.mockResolvedValue(true);
    mockedAssertConsumerSocketAgentAccess.mockResolvedValue({
      type: "user",
      id: "user-1",
      role: "user",
    });
    const traceStub = {
      addPhaseMs: vi.fn(),
      finalizeOnce: vi.fn(),
      isFinalized: vi.fn(() => false),
      getPhasesSnapshot: vi.fn(() => ({ encode_ms: 1.5, emit_to_socket_ms: 0.2 })),
    } as never;
    mockedCreateBridgeLatencyTraceIfSampled.mockReturnValue(traceStub);
    mockedCreateBridgeLatencyTraceForRequest.mockReturnValue(traceStub);
  });

  it.each([
    { command: { method: "rpc.discover", id: null }, notification: true },
    {
      command: [validPayload.command, { ...validPayload.command, id: "second" }],
      notification: false,
    },
  ])(
    "echoes the external id independently of the generated requestId for $command",
    async ({ command, notification }) => {
      const socket = buildSocket();
      const clientRequestId = "c".repeat(128);
      mockedExecuteAuthorizedAgentCommand.mockResolvedValue(
        notification
          ? { notification: true, requestId: "generated", acceptedCommands: 1 }
          : ({
              requestId: "generated",
              response: { type: "batch", success: true, items: [] },
            } as never),
      );
      await handleAgentsCommand(
        socket as never,
        encodePayloadFrame({
          ...validPayload,
          requestId: "untrusted",
          clientRequestId,
          command,
        }),
      );
      expectAgentsCommandResponse(socket.emit, {
        success: true,
        requestId: "generated",
        clientRequestId,
      });
      expect(mockedExecuteAuthorizedAgentCommand.mock.calls[0]?.[0]).not.toHaveProperty(
        "clientRequestId",
      );
    },
  );

  it.each(["", "   ", 12, null, "x".repeat(129)])(
    "rejects invalid clientRequestId %s without echo or dispatch",
    async (clientRequestId) => {
      const socket = buildSocket();
      await handleAgentsCommand(socket as never, { ...validPayload, clientRequestId });
      expectAgentsCommandResponse(socket.emit, {
        success: false,
        error: { code: "VALIDATION_ERROR" },
      });
      const frame = decodePayloadFrame(socket.emit.mock.calls[0]?.[1]);
      expect(frame.ok && frame.value.data).not.toHaveProperty("clientRequestId");
      expect(mockedExecuteAuthorizedAgentCommand).not.toHaveBeenCalled();
    },
  );

  it("correlates invalid metadata before authorization and dispatch", async () => {
    const socket = buildSocket();
    await handleAgentsCommand(socket as never, {
      ...validPayload,
      clientRequestId: "outer",
      command: { ...validPayload.command, meta: { traceparent: "invalid" } },
    });
    expectAgentsCommandResponse(socket.emit, {
      success: false,
      clientRequestId: "outer",
      requestId: "req-1",
      error: { code: "VALIDATION_ERROR" },
    });
    expect(mockedExecuteAuthorizedAgentCommand).not.toHaveBeenCalled();
  });

  it("marks interrupted requests as dispatched without exposing private details", async () => {
    const socket = buildSocket();
    mockedExecuteAuthorizedAgentCommand.mockRejectedValue(new AgentResponseInterruptedError());
    await handleAgentsCommand(socket as never, { ...validPayload, clientRequestId: "outer" });
    expectAgentsCommandResponse(socket.emit, {
      success: false,
      requestId: "req-1",
      clientRequestId: "outer",
      error: {
        statusCode: 503,
        code: "SERVICE_UNAVAILABLE",
        details: { commandDispatched: true, outcomeUnknown: true },
      },
    });
  });

  it("preserves legacy responses without an external id or a false dispatch marker", async () => {
    const socket = buildSocket();
    mockedExecuteAuthorizedAgentCommand.mockRejectedValue(
      new AppError("Not ready", {
        statusCode: 503,
        code: "SERVICE_UNAVAILABLE",
        details: { private: "internal" },
      }),
    );
    await handleAgentsCommand(socket as never, validPayload);
    const frame = decodePayloadFrame(socket.emit.mock.calls[0]?.[1]);
    expect(frame.ok && frame.value.data).toEqual({
      success: false,
      requestId: "req-1",
      error: { statusCode: 503, code: "SERVICE_UNAVAILABLE", message: "Not ready" },
    });
  });

  it.each([true, false])(
    "echoes correlation under overload (framed=%s) without dispatch",
    async (framed) => {
      const socket = buildSocket();
      const body = { ...validPayload, clientRequestId: "client-1" };
      const preparation = new ConsumerPreparationCoordinator({ perHub: 1, perSocket: 1 });
      await rejectOverloadedCommand(
        socket as never,
        framed ? encodePayloadFrame(body) : body,
        preparation,
        { code: "SERVICE_UNAVAILABLE", statusCode: 503, message: "Busy", retryAfterMs: 100 },
      );
      expectAgentsCommandResponse(socket.emit, {
        success: false,
        clientRequestId: "client-1",
        requestId: "req-1",
        error: { code: "SERVICE_UNAVAILABLE" },
      });
      expect(mockedExecuteAuthorizedAgentCommand).not.toHaveBeenCalled();
    },
  );

  it("preserves an older Node command with a long RPC id copied into both outer ids", async () => {
    const socket = buildSocket();
    const id = "x".repeat(129);
    mockedExecuteAuthorizedAgentCommand.mockResolvedValue({
      requestId: id,
      response: { type: "single", success: true, item: { id, result: { ok: true } } },
    } as never);
    await handleAgentsCommand(socket as never, {
      ...validPayload,
      command: { ...validPayload.command, id },
      requestId: id,
      clientRequestId: id,
    });
    expectAgentsCommandResponse(socket.emit, { success: true, requestId: id });
    const frame = decodePayloadFrame(socket.emit.mock.calls[0]?.[1]);
    expect(frame.ok && frame.value.data).not.toHaveProperty("clientRequestId");
  });

  it("emits protocol error when payload is not an object or PayloadFrame", async () => {
    const socket = buildSocket();

    await handleAgentsCommand(socket as never, "invalid");

    expect(socket.emit).toHaveBeenCalledWith(
      socketEvents.appError,
      buildLegacySocketAppErrorPayload(
        "SOCKET_PROTOCOL_ERROR",
        "agents:command payload must be an object or PayloadFrame",
      ),
    );
  });

  it("accepts inbound PayloadFrame and emits framed command response", async () => {
    const socket = buildSocket();
    mockedExecuteAuthorizedAgentCommand.mockResolvedValue({
      requestId: "req-1",
      response: {
        type: "single",
        success: true,
        item: { id: "req-1", result: { ok: true } },
      },
    } as never);

    await handleAgentsCommand(
      socket as never,
      encodePayloadFrame(validPayload, { requestId: "req-1", omitTraceId: true }),
    );

    await vi.waitFor(() => {
      expectAgentsCommandResponse(socket.emit, {
        success: true,
        requestId: "req-1",
        response: {
          type: "single",
          success: true,
          item: { id: "req-1", result: { ok: true } },
        },
      });
    });
  });

  it("emits validation error response when payload schema is invalid", async () => {
    const socket = buildSocket();

    await handleAgentsCommand(socket as never, { agentId: "agent-1" });

    expectAgentsCommandResponse(socket.emit, {
      success: false,
      error: {
        code: "VALIDATION_ERROR",
      },
    });
  });

  it("returns RATE_LIMITED when the per-socket inflight gate is full", async () => {
    mockedTryAcquire.mockReturnValue(false);
    const socket = buildSocket();

    await handleAgentsCommand(socket as never, validPayload);

    expect(mockedAllowAgentsCommandSocket).not.toHaveBeenCalled();
    expect(mockedReleaseInflight).not.toHaveBeenCalled();
    expectAgentsCommandResponse(socket.emit, {
      success: false,
      requestId: "req-1",
      error: {
        code: "RATE_LIMITED",
        message: "Per-socket inflight gate exceeded",
        statusCode: 429,
      },
    });
  });

  it("includes command id as requestId on validation errors when present", async () => {
    const socket = buildSocket();

    await handleAgentsCommand(socket as never, {
      agentId: "agent-1",
      command: {
        jsonrpc: "2.0",
        id: "partial-req-1",
        method: "sql.execute",
      },
    });

    expectAgentsCommandResponse(socket.emit, {
      success: false,
      requestId: "partial-req-1",
      error: {
        code: "VALIDATION_ERROR",
      },
    });
  });

  it("does not emit command response when socket is disconnected", async () => {
    mockedTryAcquire.mockReturnValue(false);
    const socket = { ...buildSocket(), connected: false };

    await handleAgentsCommand(socket as never, validPayload);

    expect(socket.emit).not.toHaveBeenCalled();
  });

  it("rejects when socket command rate limit is exceeded", async () => {
    const socket = buildSocket();
    mockedAllowAgentsCommandSocket.mockResolvedValue(false);

    await handleAgentsCommand(socket as never, validPayload);

    await vi.waitFor(() => {
      expectAgentsCommandResponse(socket.emit, {
        success: false,
        requestId: "req-1",
        error: {
          code: "TOO_MANY_REQUESTS",
          message: "Too many agent commands, please try again later.",
          statusCode: 429,
        },
      });
    });
  });

  it("emits accepted notification responses for notification commands", async () => {
    const socket = buildSocket();
    mockedExecuteAuthorizedAgentCommand.mockResolvedValue({
      notification: true,
      requestId: "notif-1",
      acceptedCommands: 1,
    } as never);

    await handleAgentsCommand(socket as never, validPayload);

    await vi.waitFor(() => {
      expectAgentsCommandResponse(socket.emit, {
        success: true,
        requestId: "notif-1",
        response: {
          type: "notification",
          accepted: true,
          acceptedCommands: 1,
        },
      });
    });
  });

  it("emits success response and extracts streamId from normalized rpc result", async () => {
    const socket = buildSocket();
    mockedExecuteAuthorizedAgentCommand.mockResolvedValue({
      requestId: "req-1",
      response: {
        type: "single",
        success: true,
        item: {
          id: "req-1",
          success: true,
          result: {
            stream_id: "stream-1",
            rows: [],
          },
        },
      },
    } as never);

    await handleAgentsCommand(socket as never, validPayload);

    await vi.waitFor(() => {
      expectAgentsCommandResponse(socket.emit, {
        success: true,
        requestId: "req-1",
        response: {
          type: "single",
          success: true,
          item: {
            id: "req-1",
            success: true,
            result: {
              stream_id: "stream-1",
              rows: [],
            },
          },
        },
        streamId: "stream-1",
      });
    });
  });

  it("adds retryAfterSeconds for normalized RPC rate-limit errors", async () => {
    const socket = buildSocket();
    mockedExecuteAuthorizedAgentCommand.mockResolvedValue({
      requestId: "req-1",
      response: {
        type: "single",
        success: false,
        item: {
          id: "req-1",
          success: false,
          error: {
            code: -32013,
            message: "rate_limited",
            data: { retry_after_ms: 2500 },
          },
        },
      },
    } as never);

    await handleAgentsCommand(socket as never, validPayload);

    await vi.waitFor(() => {
      expectAgentsCommandResponse(socket.emit, {
        success: true,
        requestId: "req-1",
        retryAfterSeconds: 3,
      });
    });
  });

  it("emits normalized agent_offline when execution throws AgentDisconnectedBeforeDispatchError", async () => {
    const socket = buildSocket();
    mockedExecuteAuthorizedAgentCommand.mockRejectedValue(
      new AgentDisconnectedBeforeDispatchError("agent-1", {
        jsonrpc: "2.0",
        id: validPayload.command.id,
        method: "sql.execute",
        params: validPayload.command.params,
      }),
    );

    await handleAgentsCommand(socket as never, validPayload);

    await vi.waitFor(() => {
      expectAgentsCommandResponse(socket.emit, {
        success: true,
        requestId: "req-1",
        response: {
          type: "single",
          success: false,
          item: {
            id: "req-1",
            success: false,
            error: {
              code: -32_000,
              message: "agent_offline",
              data: {
                reason: "agent_disconnected_at_dispatch",
                agent_id: "agent-1",
              },
            },
          },
        },
      });
    });
  });

  it("emits app error details when command execution throws an AppError", async () => {
    const socket = buildSocket();
    mockedExecuteAuthorizedAgentCommand.mockRejectedValue(
      new AppError("Agent unavailable", {
        statusCode: 503,
        code: "SERVICE_UNAVAILABLE",
      }),
    );

    await handleAgentsCommand(socket as never, validPayload);

    await vi.waitFor(() => {
      expectAgentsCommandResponse(socket.emit, {
        success: false,
        requestId: "req-1",
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "Agent unavailable",
          statusCode: 503,
        },
      });
    });
  });

  it("preserves capability diagnostics in socket refusals", async () => {
    const socket = buildSocket();
    mockedExecuteAuthorizedAgentCommand.mockRejectedValue(
      new AppError("Recurso indisponível", {
        code: "CAPABILITY_UNAVAILABLE",
        statusCode: 409,
        details: {
          capability: "agentActions.io v1",
          reason: "disabled",
          effects_possible: false,
          token: "secret",
        },
      }),
    );
    await handleAgentsCommand(socket as never, validPayload);
    await vi.waitFor(() =>
      expectAgentsCommandResponse(socket.emit, {
        success: false,
        requestId: "req-1",
        error: {
          code: "CAPABILITY_UNAVAILABLE",
          details: {
            capability: "agentActions.io v1",
            reason: "disabled",
            effects_possible: false,
          },
        },
      }),
    );
  });

  it("preserves only safe action reconciliation details in socket failures", async () => {
    const socket = buildSocket();
    mockedExecuteAuthorizedAgentCommand.mockRejectedValue(
      new AppError("Reconcile execution", {
        statusCode: 503,
        code: "ACTION_OUTCOME_UNKNOWN",
        details: {
          diagnostic_id: "diag",
          effects_possible: true,
          recovery: "query_execution",
          payload: "private",
        },
      }),
    );
    await handleAgentsCommand(socket as never, validPayload);
    await vi.waitFor(() => {
      expectAgentsCommandResponse(socket.emit, {
        success: false,
        requestId: "req-1",
        error: {
          code: "ACTION_OUTCOME_UNKNOWN",
          details: {
            diagnostic_id: "diag",
            effects_possible: true,
            recovery: "query_execution",
          },
        },
      });
      const wire = socket.emit.mock.calls.find(
        (call) => call[0] === socketEvents.agentsCommandResponse,
      )?.[1];
      const decoded = decodePayloadFrame(wire);
      expect(decoded.ok && JSON.stringify(decoded.value.data)).not.toContain("private");
    });
  });

  it("does not expose unexpected native exception messages to the consumer", async () => {
    const socket = buildSocket();
    mockedExecuteAuthorizedAgentCommand.mockRejectedValue(new Error("private command payload"));
    await handleAgentsCommand(socket as never, validPayload);
    await vi.waitFor(() => {
      expectAgentsCommandResponse(socket.emit, {
        success: false,
        requestId: "req-1",
        error: { code: "COMMAND_FAILED", message: "Command execution failed" },
      });
    });
  });

  describe("requestServerTimings opt-in", () => {
    it("does not include serverTimings on the response when the flag is absent", async () => {
      const socket = buildSocket();
      mockedExecuteAuthorizedAgentCommand.mockResolvedValue({
        requestId: "req-1",
        response: {
          type: "single",
          success: true,
          item: { id: "req-1", result: { ok: true } },
        },
      } as never);

      await handleAgentsCommand(socket as never, validPayload);

      await vi.waitFor(() => {
        const wirePayload = socket.emit.mock.calls.find(
          (call) => call[0] === socketEvents.agentsCommandResponse,
        )?.[1];
        expect(wirePayload).toBeDefined();
        const decoded = decodePayloadFrame(wirePayload);
        expect(decoded.ok).toBe(true);
        if (decoded.ok) {
          expect(decoded.value.data).not.toHaveProperty("serverTimings");
        }
      });
    });

    it("attaches serverTimings to the success envelope when the flag is set", async () => {
      const socket = buildSocket();
      mockedExecuteAuthorizedAgentCommand.mockResolvedValue({
        requestId: "req-1",
        response: {
          type: "single",
          success: true,
          item: { id: "req-1", result: { ok: true } },
        },
      } as never);

      await handleAgentsCommand(socket as never, { ...validPayload, requestServerTimings: true });

      await vi.waitFor(() => {
        const wirePayload = socket.emit.mock.calls.find(
          (call) => call[0] === socketEvents.agentsCommandResponse,
        )?.[1];
        expect(wirePayload).toBeDefined();
        const decoded = decodePayloadFrame(wirePayload);
        expect(decoded.ok).toBe(true);
        if (decoded.ok) {
          expect(decoded.value.data).toMatchObject({
            success: true,
            serverTimings: {
              schemaVersion: 1,
              phasesMs: expect.any(Object),
            },
          });
        }
      });
    });

    it("forces an active latency trace when the consumer requested serverTimings", async () => {
      const socket = buildSocket();
      mockedExecuteAuthorizedAgentCommand.mockResolvedValue({
        requestId: "req-1",
        response: { type: "single", success: true, item: { id: "req-1", result: {} } },
      } as never);

      await handleAgentsCommand(socket as never, { ...validPayload, requestServerTimings: true });

      expect(mockedCreateBridgeLatencyTraceForRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          channel: "consumer_socket",
          userId: "user-1",
          forceActive: true,
        }),
      );
    });

    it("increments serverTimings opt-in counter for the agents_command channel", async () => {
      vi.mocked(noteServerTimingsOptIn).mockClear();
      const socket = buildSocket();
      mockedExecuteAuthorizedAgentCommand.mockResolvedValue({
        requestId: "req-1",
        response: { type: "single", success: true, item: { id: "req-1", result: {} } },
      } as never);

      await handleAgentsCommand(socket as never, { ...validPayload, requestServerTimings: true });

      expect(noteServerTimingsOptIn).toHaveBeenCalledWith("agents_command");
    });

    it("does not increment serverTimings opt-in counter when the flag is absent", async () => {
      vi.mocked(noteServerTimingsOptIn).mockClear();
      const socket = buildSocket();
      mockedExecuteAuthorizedAgentCommand.mockResolvedValue({
        requestId: "req-1",
        response: { type: "single", success: true, item: { id: "req-1", result: {} } },
      } as never);

      await handleAgentsCommand(socket as never, validPayload);

      expect(noteServerTimingsOptIn).not.toHaveBeenCalled();
    });
  });
});
