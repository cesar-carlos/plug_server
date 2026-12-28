import type { ConsumerPreparationCoordinator } from "../hub/scheduling/consumer_preparation_coordinator";
/**
 * Socket handler for consumer commands to agents.
 * Reuses executeAgentCommand use case and shared validation (including auto JSON-RPC `id` when omitted).
 *
 * Wire format: outbound `agents:command_response` and stream events use `PayloadFrame` by default;
 * inbound `agents:command` accepts both plain JSON (legacy) and `PayloadFrame` during migration.
 * Set `SOCKET_AGENTS_COMMAND_COMPAT_MODE=raw_json` for legacy outbound plain JSON.
 * See `agentsCommandWireMigration` in `agent_bridge_parity.ts`.
 */

import type { Socket } from "socket.io";

import { executeAuthorizedAgentCommand } from "../../../application/agent_commands/execute_authorized_agent_command";
import {
  auditCommand,
  auditRejectedCommand,
} from "../../../application/agent_commands/command_audit";
import { container } from "../../../shared/di/container";
import { createBridgeLatencyTraceForRequest } from "../../../application/services/bridge_latency_trace_builder";
import { buildServerTimingsEnvelope } from "../../../application/services/server_timings_envelope";
import { dispatchRpcCommandToAgent } from "../hub/relay/rpc_bridge";
import { buildAgentOfflineNormalizedResponse } from "../../http/serializers/agent_offline_bridge_response";
import { normalizeAgentRpcResponse } from "../../http/serializers/agent_rpc_response.serializer";
import { env } from "../../../shared/config/env";
import { commandOutcomeUnknown } from "../../../shared/errors/uncertain_delivery";
import { buildLegacySocketAppErrorPayload } from "../../../shared/constants/socket_app_error";
import { socketEvents } from "../../../shared/constants/socket_events";
import { isRecord, toRequestId } from "../../../shared/utils/rpc_types";
import { logAgentCommandFailure } from "../../../shared/utils/agent_command_diagnostics";
import { AgentDisconnectedBeforeDispatchError } from "../../../shared/errors/agent_disconnected_before_dispatch.error";
import { AppError } from "../../../shared/errors/app_error";
import { actionIoErrorDetails } from "../../../shared/utils/action_io_error_details";
import {
  allowAgentsCommandSocketAsync,
  estimateAgentsCommandRateLimitCost,
} from "../hub/rate_limits/agents_command_socket_rate_limiter";
import { assertConsumerSocketAgentAccess } from "./consumer_socket_guard";
import { registerConsumerCommandAbortController } from "./consumer_command_abort_registry";
import {
  releaseSocketInflightSlot,
  tryAcquireSocketInflightSlot,
} from "./per_socket_inflight_gate";
import { toCorrelationIds } from "../hub/relay/rpc_bridge_command_helpers";
import { resolveAppErrorRetryAfterMs, resolveRpcRetryAfterSeconds } from "./socket_retry_after";
import {
  noteAgentsCommandRetryAfterSecondsPropagated,
  noteServerTimingsOptIn,
  noteSocketErrorRetryAfterMsPropagated,
} from "../../../shared/metrics/socket_consumer.metrics";
import {
  buildAgentsCommandResponseForWire,
  buildAgentsCommandStreamEventForWire,
  decodeAgentsCommandInboundPayload,
  type AgentsCommandResponsePayload,
  socketCommandBodySchema,
  validClientCorrelation,
  type AgentsCommandWireEncodeOptions,
} from "./agents_command_wire";

import { touchConsumerRegistryOnSocketActivity } from "../hub/scheduling/consumer_idle_touch_events";

/**
 * Best-effort correlation id from a plain JSON (or already-decoded) `agents:command` body.
 * Used for overload/validation error responses before full schema validation.
 */
export const extractAgentsCommandRequestId = (rawPayload: unknown): string | undefined => {
  if (!isRecord(rawPayload)) {
    return undefined;
  }
  const command = rawPayload.command;
  if (Array.isArray(command)) {
    for (const item of command) {
      if (isRecord(item)) {
        const id = toRequestId(item.id);
        if (id) {
          return id;
        }
      }
    }
    return undefined;
  }
  if (isRecord(command)) {
    return toRequestId(command.id) ?? undefined;
  }
  return undefined;
};

const emitCommandResponse = async (
  socket: Socket,
  payload: AgentsCommandResponsePayload,
  options?: AgentsCommandWireEncodeOptions,
): Promise<void> => {
  if (!socket.connected) {
    return;
  }
  const requestId = "requestId" in payload ? payload.requestId : undefined;
  const wire = await buildAgentsCommandResponseForWire(payload, {
    ...(requestId !== undefined ? { requestId } : {}),
    ...options,
  });
  // Re-read after await: encode can race a disconnect; Socket.IO narrows `connected` to `true`.
  if (!socket.connected) {
    return;
  }
  socket.emit(socketEvents.agentsCommandResponse, wire);
};

/** Preserve correlation even when the consumer is blocked before command validation. */
export const rejectOverloadedCommand = async (
  socket: Socket,
  raw: unknown,
  preparation: ConsumerPreparationCoordinator,
  error: Extract<AgentsCommandResponsePayload, { success: false }>["error"],
): Promise<void> => {
  if (!socket.connected) return;
  const prepared = await preparation.run(socket.id, raw, () =>
    decodeAgentsCommandInboundPayload(raw),
  );
  if (prepared.cancelled || !socket.connected) return;
  const body = prepared.value.ok ? prepared.value.data : undefined;
  auditRejectedCommand("agents:command", socket.data.user, body, "limited");
  const requestId = extractAgentsCommandRequestId(body);
  await emitCommandResponse(socket, {
    success: false,
    ...validClientCorrelation(body),
    ...(requestId !== undefined ? { requestId } : {}),
    error,
  });
};

const emitAppError = (socket: Socket, message: string, code = "SOCKET_PROTOCOL_ERROR"): void => {
  socket.emit(socketEvents.appError, buildLegacySocketAppErrorPayload(code, message));
};

export const handleAgentsCommand = (
  socket: Socket,
  rawPayload: unknown,
  preparation?: ConsumerPreparationCoordinator,
): Promise<void> => runAgentsCommand(socket, rawPayload, preparation);

const runAgentsCommand = async (
  socket: Socket,
  rawPayload: unknown,
  preparation?: ConsumerPreparationCoordinator,
): Promise<void> => {
  const prepare = async (): Promise<{
    decodedInbound: Awaited<ReturnType<typeof decodeAgentsCommandInboundPayload>>;
    parsed: ReturnType<typeof socketCommandBodySchema.safeParse> | null;
  }> => {
    const decodedInbound = await decodeAgentsCommandInboundPayload(rawPayload);
    return {
      decodedInbound,
      parsed: decodedInbound.ok ? socketCommandBodySchema.safeParse(decodedInbound.data) : null,
    };
  };
  const prepared = preparation
    ? await preparation.run(socket.id, rawPayload, prepare)
    : { cancelled: false as const, value: await prepare() };
  if (prepared.cancelled || socket.connected === false) return;
  const { decodedInbound, parsed } = prepared.value;
  if (!decodedInbound.ok) {
    auditRejectedCommand("agents:command", socket.data.user, undefined, "invalid");
    emitAppError(socket, decodedInbound.message);
    return;
  }

  if (parsed === null) return;
  if (!parsed.success) {
    auditRejectedCommand("agents:command", socket.data.user, decodedInbound.data, "invalid");
    const firstIssue = parsed.error.issues[0];
    const message = firstIssue
      ? `${firstIssue.path.join(".")}: ${firstIssue.message}`
      : "Validation failed";
    const requestIdFallback = extractAgentsCommandRequestId(decodedInbound.data);
    await emitCommandResponse(socket, {
      success: false,
      ...(requestIdFallback !== undefined ? { requestId: requestIdFallback } : {}),
      ...validClientCorrelation(decodedInbound.data),
      error: { code: "VALIDATION_ERROR", message },
    });
    return;
  }

  // Valid inbound command counts as meaningful activity (not malformed spam).
  touchConsumerRegistryOnSocketActivity(socket.id);

  const userSub = typeof socket.data.user?.sub === "string" ? socket.data.user.sub : undefined;
  const body = parsed.data;
  const audit = {
    channel: "agents:command" as const,
    actor: socket.data.user,
    agentId: body.agentId,
    command: body.command,
  };
  const correlationRequestId = toCorrelationIds(body.command)[0];
  const responseWireOptions = {
    ...(body.clientRequestId !== undefined ? { clientRequestId: body.clientRequestId } : {}),
    ...(body.payloadFrameCompression !== undefined
      ? { payloadFrameCompression: body.payloadFrameCompression }
      : {}),
  };
  if (!tryAcquireSocketInflightSlot(socket, env.socketConsumerMaxInflightPerSocket)) {
    auditCommand(audit, { outcome: "limited" });
    await emitCommandResponse(
      socket,
      {
        success: false,
        ...(correlationRequestId !== undefined ? { requestId: correlationRequestId } : {}),
        error: {
          code: "RATE_LIMITED",
          message: "Per-socket inflight gate exceeded",
          statusCode: 429,
        },
      },
      responseWireOptions,
    );
    return;
  }

  if (body.requestServerTimings === true) {
    noteServerTimingsOptIn("agents_command");
  }
  // Force-active the trace when the consumer opted into `meta.serverTimings`,
  // even if the global sampling toggle is off; otherwise fall back to the
  // sampled factory so production cost is unchanged for opt-out consumers.
  const latencyTrace = createBridgeLatencyTraceForRequest({
    channel: "consumer_socket",
    userId: userSub,
    forceActive: body.requestServerTimings === true,
  });
  const includeServerTimings = body.requestServerTimings === true && latencyTrace !== null;
  const rateLimitCost = estimateAgentsCommandRateLimitCost(body.command);
  const abortController = new AbortController();
  const startMs = Date.now();
  const unregisterAbortController = registerConsumerCommandAbortController(
    socket.id,
    abortController,
  );
  const streamHandlers = {
    consumerSocketId: socket.id,
    onChunk: (payload: Record<string, unknown>): void => {
      socket.emit(
        socketEvents.agentsCommandStreamChunk,
        buildAgentsCommandStreamEventForWire(payload, {
          ...(correlationRequestId !== undefined ? { requestId: correlationRequestId } : {}),
        }),
      );
    },
    onComplete: (payload: Record<string, unknown>): void => {
      socket.emit(
        socketEvents.agentsCommandStreamComplete,
        buildAgentsCommandStreamEventForWire(payload, {
          ...(correlationRequestId !== undefined ? { requestId: correlationRequestId } : {}),
        }),
      );
    },
  } as const;

  await (async () => {
    let completed = false;
    try {
      if (!(await allowAgentsCommandSocketAsync(userSub, socket.id, rateLimitCost))) {
        auditCommand(audit, { outcome: "limited" });
        completed = true;
        await emitCommandResponse(
          socket,
          {
            success: false,
            ...(correlationRequestId !== undefined ? { requestId: correlationRequestId } : {}),
            error: {
              code: "TOO_MANY_REQUESTS",
              message: "Too many agent commands, please try again later.",
              statusCode: 429,
            },
          },
          responseWireOptions,
        );
        return;
      }

      const principal = await assertConsumerSocketAgentAccess(
        socket.data.user,
        body.agentId,
        socket,
      );

      const result = await executeAuthorizedAgentCommand(
        {
          principal,
          agentId: body.agentId,
          command: body.command,
          onPrepared: (command) => {
            audit.command = command;
          },
          ...(body.timeoutMs !== undefined ? { timeoutMs: body.timeoutMs } : {}),
          ...(body.pagination !== undefined ? { pagination: body.pagination } : {}),
          ...(body.payloadFrameCompression !== undefined
            ? { payloadFrameCompression: body.payloadFrameCompression }
            : {}),
          signal: abortController.signal,
          ...(latencyTrace ? { latencyTrace } : {}),
        },
        container.agentAccessService,
        (input) =>
          dispatchRpcCommandToAgent({
            ...input,
            streamHandlers,
          }),
        normalizeAgentRpcResponse,
      );

      auditCommand(audit, { result });
      completed = true;
      if ("notification" in result && result.notification) {
        const tWrite = performance.now();
        await emitCommandResponse(
          socket,
          {
            success: true,
            requestId: result.requestId,
            response: {
              type: "notification",
              accepted: true,
              acceptedCommands: result.acceptedCommands,
            },
            ...(includeServerTimings
              ? { serverTimings: buildServerTimingsEnvelope(latencyTrace!) }
              : {}),
          },
          responseWireOptions,
        );
        latencyTrace?.addPhaseMs("response_write_ms", performance.now() - tWrite);
        latencyTrace?.finalizeOnce({ outcome: "notification" });
        return;
      }
      if (!("response" in result)) {
        throw new Error("Invalid command result: missing response payload");
      }

      const normalizedResponse = result.response;
      const streamId = isRecord(normalizedResponse)
        ? (() => {
            const item = isRecord(normalizedResponse.item) ? normalizedResponse.item : null;
            const rpcResult = item && isRecord(item.result) ? item.result : null;
            return rpcResult ? toRequestId(rpcResult.stream_id) : null;
          })()
        : null;

      const tWrite = performance.now();
      const retryAfterSeconds = resolveRpcRetryAfterSeconds(normalizedResponse);
      if (retryAfterSeconds !== undefined) {
        noteAgentsCommandRetryAfterSecondsPropagated();
      }
      await emitCommandResponse(
        socket,
        {
          success: true,
          requestId: result.requestId,
          response: normalizedResponse,
          ...(streamId ? { streamId } : {}),
          ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
          ...(includeServerTimings
            ? { serverTimings: buildServerTimingsEnvelope(latencyTrace!) }
            : {}),
        },
        responseWireOptions,
      );
      latencyTrace?.addPhaseMs("response_write_ms", performance.now() - tWrite);
      latencyTrace?.finalizeOnce({ outcome: "success" });
    } catch (err: unknown) {
      if (!completed) auditCommand(audit, { error: err, aborted: abortController.signal.aborted });
      logAgentCommandFailure({
        channel: "consumer_socket",
        actorId: userSub,
        agentId: body.agentId,
        command: body.command,
        elapsedMs: Date.now() - startMs,
        error: err,
        aborted: abortController.signal.aborted,
      });
      if (err instanceof AgentDisconnectedBeforeDispatchError) {
        if (toCorrelationIds(err.command).length === 0) {
          if (latencyTrace && !latencyTrace.isFinalized()) {
            latencyTrace.finalizeOnce({
              outcome: "error",
              httpStatus: 503,
              errorCode: "SERVICE_UNAVAILABLE",
            });
          }
          await emitCommandResponse(
            socket,
            {
              success: false,
              error: {
                code: "SERVICE_UNAVAILABLE",
                message: `Agent ${err.agentId} is disconnected`,
                statusCode: 503,
              },
              ...(includeServerTimings
                ? { serverTimings: buildServerTimingsEnvelope(latencyTrace!) }
                : {}),
            },
            responseWireOptions,
          );
          return;
        }

        const { requestId, response: offlineRpcEnvelope } = buildAgentOfflineNormalizedResponse(
          err.agentId,
          err.command,
        );
        const tWriteOffline = performance.now();
        await emitCommandResponse(
          socket,
          {
            success: true,
            requestId,
            response: offlineRpcEnvelope,
            ...(includeServerTimings
              ? { serverTimings: buildServerTimingsEnvelope(latencyTrace!) }
              : {}),
          },
          responseWireOptions,
        );
        latencyTrace?.addPhaseMs("response_write_ms", performance.now() - tWriteOffline);
        latencyTrace?.finalizeOnce({
          outcome: "error",
          httpStatus: 200,
          errorCode: "AGENT_OFFLINE",
        });
        return;
      }

      const appError = err instanceof AppError ? err : undefined;
      const code = appError?.code ?? "COMMAND_FAILED";
      const details =
        code === "SERVICE_UNAVAILABLE" && appError?.details === commandOutcomeUnknown
          ? commandOutcomeUnknown
          : code.startsWith("ACTION_") ||
              code === "OUTPUT_EXPIRED" ||
              code === "CAPABILITY_UNAVAILABLE"
            ? actionIoErrorDetails(appError?.details)
            : {};
      const message = appError?.message ?? "Command execution failed";
      const statusCode = appError?.statusCode;
      const retryAfterMs = resolveAppErrorRetryAfterMs(err);
      if (retryAfterMs !== undefined) {
        noteSocketErrorRetryAfterMsPropagated();
      }

      if (latencyTrace && !latencyTrace.isFinalized()) {
        latencyTrace.finalizeOnce({
          outcome: "error",
          ...(typeof statusCode === "number" ? { httpStatus: statusCode } : {}),
          errorCode: code,
        });
      }

      await emitCommandResponse(
        socket,
        {
          success: false,
          ...(correlationRequestId !== undefined ? { requestId: correlationRequestId } : {}),
          error: {
            code,
            message,
            ...(Object.keys(details).length > 0 ? { details } : {}),
            ...(typeof statusCode === "number" ? { statusCode } : {}),
            ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
          },
          ...(includeServerTimings
            ? { serverTimings: buildServerTimingsEnvelope(latencyTrace!) }
            : {}),
        },
        responseWireOptions,
      );
    } finally {
      unregisterAbortController();
      releaseSocketInflightSlot(socket);
    }
  })();
};
