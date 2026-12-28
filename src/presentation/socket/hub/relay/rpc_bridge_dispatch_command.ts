import { markRegistrationFrame } from "../handshake/registration_pull";
import { probeActionIoClock, type ActionIoClockSocket } from "./action_io_clock_probe";
import { capabilityUnavailable } from "../../../../shared/errors/capability_unavailable";
import { createActionIoReadCancellation } from "./action_io_read_cancellation";
import { actionIoReadCapacity } from "../../../../shared/di/action_io_read_capacity";
import { actionIoQueueSignal } from "../../../../application/agent_commands/action_io_deadline";
import {
  remainingActionIoWaitMs,
  applyActionIoDeadline,
  assertActionIoDeadline,
} from "../../../../application/agent_commands/action_io_deadline";
import {
  captureActionIoBatch,
  captureActionIoExpectation,
} from "../../../../shared/validators/action_io_response_expectation";
import { isActionMutationMethod } from "../../../../application/agent_commands/action_io_method_policy";
import { isProtectedBatch } from "../../../../application/agent_commands/sql_operation_transport_guard";
import {
  assertCommandTransport,
  requiresLiveCommandCapability,
} from "../../../../application/agent_commands/command_transport_guard";
import { randomUUID } from "node:crypto";

import {
  inferBridgeCommandMethod,
  type BridgeLatencyTraceSession,
} from "../../../../application/services/bridge_latency_trace_builder";
import {
  observeBridgeRpcMethod,
  type BridgeRpcMethodMetricOutcome,
} from "../../../../application/services/bridge_rpc_method_metrics.service";
import {
  buildBridgeCommandReplayDetectedResponse,
  getCompletedBridgeCommandReplay,
  getSingleBridgeCommandReplayId,
  rememberCompletedBridgeCommand,
} from "../../../../application/agent_commands/bridge_command_replay_guard";
import { env } from "../../../../shared/config/env";
import {
  AgentDisconnectedBeforeDispatchError,
  AgentRouteMissingError,
} from "../../../../shared/errors/agent_disconnected_before_dispatch.error";
import {
  actionOutcomeUnknown,
  commandOutcomeUnknown,
  sqlOutcomeUnknown,
} from "../../../../shared/errors/uncertain_delivery";
import { AppError } from "../../../../shared/errors/app_error";
import {
  badRequest,
  serviceUnavailable,
  serviceUnavailableWithRetry,
} from "../../../../shared/errors/http_errors";
import {
  isGuardedQuery,
  type BridgeCommand,
  type PayloadFrameCompression,
} from "../../../../shared/validators/agent_command";
import { logger } from "../../../../shared/utils/logger";
import { noteAgentHealthRpcResponse } from "../../../../shared/metrics/socket_agent.metrics";
import { isRecord } from "../../../../shared/utils/rpc_types";
import { socketEvents } from "../../../../shared/constants/socket_events";
import {
  encodePayloadFrameBridge,
  payloadFrameEncodeOptionsFromPreference,
  type PayloadFrameEnvelope,
} from "../../../../shared/utils/payload_frame";
import { resolveAgentHubPresenceRoute } from "../../../../application/services/agent_hub_presence_sync";
import { agentRegistry } from "../registries/agent_registry";
import {
  getActiveStreamRouteByRequestId,
  hasActiveStreamRouteForRequestId,
  removeActiveStreamRoute,
} from "../registries/active_stream_registry";
import {
  ensureAgentCircuitClosed,
  noteBridgeAckRetryAttempt,
  noteBridgeAckRetryExhausted,
  registerAgentFailure,
  relayMetrics,
} from "./bridge_relay_health_metrics";
import { acquireRestAgentDispatchSlot } from "./rest_agent_dispatch_queue";
import { resolveAgentCompressionPreference } from "./relay_compression_preference";
import type { PendingRequest, StreamEventHandlers } from "../registries/rest_pending_requests";
import {
  clearRestPendingRequest,
  getRestPendingRequestByCorrelationId,
  getRestPendingRequestCount,
  tryRegisterRestPendingRequest,
} from "../registries/rest_pending_requests";
import { hasRelayRequestRoute } from "../registries/relay_request_registry";
import {
  BRIDGE_DEFAULT_WAIT_TIMEOUT_MS,
  computeBridgeWaitTimeoutMs,
} from "../../../../application/agent_commands/command_transformers";
import {
  clampCommandMaxRows,
  countBatchItems,
  isAckRetryEligibleCommand,
  isBatchCommand,
  toCorrelationIds,
  withBridgeMeta,
} from "./rpc_bridge_command_helpers";

const defaultRequestTimeoutMs = BRIDGE_DEFAULT_WAIT_TIMEOUT_MS;

export interface DispatchRpcCommandInput {
  readonly authorizeDataset?: () => Promise<void>;
  readonly agentId: string;
  readonly command: BridgeCommand;
  readonly timeoutMs?: number | undefined;
  readonly streamHandlers?: StreamEventHandlers | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Hub → agent PayloadFrame gzip policy for this dispatch. */
  readonly payloadFrameCompression?: PayloadFrameCompression | undefined;
  readonly latencyTrace?: BridgeLatencyTraceSession | undefined;
}

interface DispatchRpcCommandResponseResult {
  readonly requestId: string;
  readonly response: unknown;
}

interface DispatchRpcCommandNotificationResult {
  readonly requestId: string;
  readonly notification: true;
  readonly acceptedCommands: number;
}

export type DispatchRpcCommandResult =
  DispatchRpcCommandResponseResult | DispatchRpcCommandNotificationResult;

type AgentSocketEmitter = ActionIoClockSocket & {
  emit: (eventName: string, payload: unknown) => void;
};

export interface RpcBridgeCommandDispatchDeps {
  readonly hasRegisteredAgentSocketBridge: () => boolean;
  readonly findAgentSocketById: (socketId: string) => AgentSocketEmitter | null;
}

export const createDispatchRpcCommandToAgent = (
  deps: RpcBridgeCommandDispatchDeps,
): ((input: DispatchRpcCommandInput) => Promise<DispatchRpcCommandResult>) => {
  const { hasRegisteredAgentSocketBridge, findAgentSocketById } = deps;

  return async (input: DispatchRpcCommandInput): Promise<DispatchRpcCommandResult> => {
    const dispatchWallStart = performance.now();
    const method = inferBridgeCommandMethod(input.command);
    const channel = input.latencyTrace?.channel ?? "unknown";
    let metricOutcome: BridgeRpcMethodMetricOutcome = "error";
    let operationEmitted = false;
    let actionEmitted = false;
    let commandEmitted = false;

    try {
      if (input.signal?.aborted) {
        metricOutcome = "abort";
        throw serviceUnavailable("HTTP request aborted by client");
      }

      if (!hasRegisteredAgentSocketBridge()) {
        throw serviceUnavailable("Socket bridge is not initialized");
      }

      const registeredAgentSocketId = agentRegistry.getSocketIdByAgentId(input.agentId);
      if (!registeredAgentSocketId) {
        if (agentRegistry.hasKnownAgentId(input.agentId)) {
          throw new AgentDisconnectedBeforeDispatchError(input.agentId, input.command);
        }

        const remoteRoute = await resolveAgentHubPresenceRoute(input.agentId);
        if (
          remoteRoute !== null &&
          remoteRoute.hubInstanceId.trim() !== "" &&
          remoteRoute.hubInstanceId !== env.hubInstanceId
        ) {
          throw serviceUnavailable(
            `Agent ${input.agentId} is connected on another hub instance; sticky session affinity to that hub is required`,
          );
        }

        throw new AgentRouteMissingError(input.agentId);
      }

      const agentSocket = findAgentSocketById(registeredAgentSocketId);
      if (!agentSocket) {
        throw new AgentDisconnectedBeforeDispatchError(input.agentId, input.command);
      }
      const readiness = agentRegistry.getProtocolReadiness(input.agentId);
      if (!readiness.ready) {
        throw serviceUnavailableWithRetry(
          `Agent ${input.agentId} protocol negotiation is not ready`,
          readiness.retryAfterMs,
        );
      }
      ensureAgentCircuitClosed(input.agentId, "rest");

      if (!isRecord(input.command) && !Array.isArray(input.command)) {
        throw badRequest("Command must be a JSON object or JSON-RPC batch array");
      }

      assertCommandTransport(input.command, agentRegistry.getCapabilitiesByAgentId(input.agentId));
      const effectivePolicy = agentRegistry.resolveEffectiveDispatchPolicy(input.agentId);
      const effectiveCompressionPreference = resolveAgentCompressionPreference({
        preference: input.payloadFrameCompression,
        allowsNoneCompression: effectivePolicy.allowsNoneCompression,
        allowsGzip: effectivePolicy.allowsGzip,
        buildUnsupportedError: () =>
          serviceUnavailable("Agent transport capabilities are incompatible with hub compression"),
      });

      const rawCommand = input.command;
      if (
        isBatchCommand(rawCommand) &&
        countBatchItems(rawCommand) > effectivePolicy.maxBatchSize
      ) {
        throw badRequest(
          `Batch cannot exceed negotiated max_batch_size (${effectivePolicy.maxBatchSize})`,
        );
      }
      const clamped = clampCommandMaxRows(rawCommand, effectivePolicy.maxRows);
      if (clamped.adjusted && logger.isLevelEnabled("debug")) {
        logger.debug("bridge_command_max_rows_clamped", {
          agentId: input.agentId,
          maxRows: effectivePolicy.maxRows,
        });
      }
      const command = clamped.command;

      const correlationIds = toCorrelationIds(command);
      const firstCorrelationId = correlationIds.at(0);
      const requestId =
        !isBatchCommand(command) && firstCorrelationId ? firstCorrelationId : randomUUID();
      const traceId = randomUUID();
      input.latencyTrace?.attachDispatchMeta({
        requestId,
        traceId,
        jsonRpcMethod: inferBridgeCommandMethod(command),
        agentId: input.agentId,
      });
      const timeoutMs = computeBridgeWaitTimeoutMs(
        command,
        input.timeoutMs ?? defaultRequestTimeoutMs,
      );
      const payloadFrameEncodeOpts = payloadFrameEncodeOptionsFromPreference(
        effectiveCompressionPreference,
      );
      const replayId = getSingleBridgeCommandReplayId(command);

      const completedReplay = getCompletedBridgeCommandReplay({
        agentId: input.agentId,
        command,
      });
      if (completedReplay) {
        input.latencyTrace?.addPhaseMs(
          "dispatch_preflight_ms",
          performance.now() - dispatchWallStart,
        );
        logger.info("bridge_command_replay_detected", {
          agentId: input.agentId,
          requestId,
          idType: completedReplay.replayId.idType,
          source: "completed_window",
        });
        metricOutcome = "success";
        return {
          requestId,
          response: completedReplay.response,
        };
      }

      for (const correlationId of correlationIds) {
        if (replayId && replayId.requestId === correlationId) {
          const existingPending = getRestPendingRequestByCorrelationId(correlationId);
          if (existingPending) {
            input.latencyTrace?.addPhaseMs(
              "dispatch_preflight_ms",
              performance.now() - dispatchWallStart,
            );
            logger.info("bridge_command_replay_detected", {
              agentId: input.agentId,
              requestId,
              idType: replayId.idType,
              source: "in_flight",
            });
            metricOutcome = "success";
            return {
              requestId,
              response: buildBridgeCommandReplayDetectedResponse(replayId),
            };
          }
        }
      }

      const commandPayload = withBridgeMeta(command, {
        requestId,
        agentId: input.agentId,
        traceId,
        timestamp: new Date().toISOString(),
      });

      if (correlationIds.length === 0) {
        input.latencyTrace?.addPhaseMs(
          "dispatch_preflight_ms",
          performance.now() - dispatchWallStart,
        );
        const tQueue = performance.now();
        const releaseAgentSlot = await actionIoReadCapacity.acquire({
          command,
          agentId: input.agentId,
          signal: actionIoQueueSignal(command, timeoutMs, dispatchWallStart, input.signal),
          configuredLimit: env.socketRestAgentMaxInflight,
          acquireControl: (signal) => acquireRestAgentDispatchSlot(input.agentId, signal),
        });
        input.latencyTrace?.addPhaseMs("queue_wait_ms", performance.now() - tQueue);
        try {
          const clockBudget = await probeActionIoClock(
            command,
            agentRegistry.getCapabilitiesByAgentId(input.agentId),
            agentSocket,
            () => Math.min(timeoutMs, 30000) - (performance.now() - dispatchWallStart),
            input.signal,
          );
          const tEnc = performance.now();
          const wire = await encodePayloadFrameBridge(
            applyActionIoDeadline(
              command,
              commandPayload,
              remainingActionIoWaitMs(command, timeoutMs, dispatchWallStart),
              Date.now(),
              clockBudget ? { ...clockBudget } : undefined,
            ),
            {
              requestId,
              omitTraceId: true,
              ...payloadFrameEncodeOpts,
            },
          );
          input.latencyTrace?.addPhaseMs("encode_ms", performance.now() - tEnc);
          const tEmit = performance.now();
          if (requiresLiveCommandCapability(command)) {
            if (
              agentRegistry.getSocketIdByAgentId(input.agentId) !== registeredAgentSocketId ||
              !agentRegistry.getProtocolReadiness(input.agentId).ready
            ) {
              throw capabilityUnavailable("conexão autenticada", "session_changed");
            }
            assertCommandTransport(command, agentRegistry.getCapabilitiesByAgentId(input.agentId));
          }
          commandEmitted = true;
          agentSocket.emit(socketEvents.rpcRequest, wire);
          const emitEnded = performance.now();
          input.latencyTrace?.addPhaseMs("emit_to_socket_ms", emitEnded - tEmit);

          metricOutcome = "notification";
          return {
            requestId,
            notification: true,
            acceptedCommands: isBatchCommand(command) ? command.length : 1,
          };
        } catch (error: unknown) {
          registerAgentFailure(input.agentId, "rest");
          throw error instanceof Error ? error : serviceUnavailable("Failed to emit rpc:request");
        } finally {
          releaseAgentSlot();
        }
      }

      if (getRestPendingRequestCount() >= env.socketRestMaxPendingRequests) {
        relayMetrics.restGlobalPendingCapRejected += 1;
        throw serviceUnavailableWithRetry(
          "REST bridge pending request capacity reached",
          env.socketRestAgentQueueWaitMs,
        );
      }
      const ackRetryEligible =
        env.socketAgentAckRetryEnabled &&
        env.socketAgentAckMaxRetries > 0 &&
        isAckRetryEligibleCommand(command);

      input.latencyTrace?.addPhaseMs(
        "dispatch_preflight_ms",
        performance.now() - dispatchWallStart,
      );

      // Idempotent release: callable both early (when the response is promoted to
      // a streaming materialization, see PendingRequest.onStreamMaterializeStarted)
      // and from the outer `finally`. Subsequent calls are no-ops, so we never
      // over-decrement the per-agent inflight counter.
      let agentSlotReleased = false;
      let rawReleaseAgentSlot: (() => void) | null = null;
      const releaseAgentSlot = (): void => {
        if (agentSlotReleased || rawReleaseAgentSlot === null) {
          return;
        }
        agentSlotReleased = true;
        rawReleaseAgentSlot();
      };

      let pendingRegistered = false;
      let pendingRequest!: PendingRequest;
      let pendingSignalListener: (() => void) | null = null;
      const readCancellation = createActionIoReadCancellation({
        command,
        logicalRequestId: Array.isArray(command) ? null : command.id,
        agentId: input.agentId,
        socket: agentSocket,
        socketId: registeredAgentSocketId,
      });
      let pendingSettled = false;

      const finalizePendingLatencyTrace = (error: Error): void => {
        if (!input.latencyTrace || input.latencyTrace.isFinalized()) {
          return;
        }
        const appErr = error instanceof AppError ? error : null;
        const msg = error.message;
        const outcome =
          msg.includes("Timed out waiting") || msg.includes("Timed out")
            ? "timeout"
            : msg.includes("aborted")
              ? "abort"
              : "error";
        input.latencyTrace.finalizeOnce({
          outcome,
          httpStatus: appErr?.statusCode ?? 503,
          errorCode: appErr?.code ?? "BRIDGE_ERROR",
        });
      };

      const clearPendingRegistration = (): void => {
        if (!pendingRegistered) {
          return;
        }
        clearTimeout(pendingRequest.timeoutHandle);
        clearRestPendingRequest(pendingRequest);
        pendingRegistered = false;
      };

      const isPendingRequestStillRegistered = (): boolean =>
        pendingRequest.correlationIds.some(
          (correlationId) => getRestPendingRequestByCorrelationId(correlationId) === pendingRequest,
        );

      const scheduleAckRetry = (wireFrame: PayloadFrameEnvelope): void => {
        if (!ackRetryEligible) {
          return;
        }

        pendingRequest.ackRetryTimer = setTimeout(() => {
          delete pendingRequest.ackRetryTimer;
          if (
            pendingSettled ||
            pendingRequest.acked ||
            !isPendingRequestStillRegistered() ||
            input.signal?.aborted === true
          ) {
            return;
          }
          if ((pendingRequest.ackRetriesAttempted ?? 0) >= env.socketAgentAckMaxRetries) {
            return;
          }

          const liveAgentSocket = findAgentSocketById(registeredAgentSocketId);
          if (!liveAgentSocket) {
            return;
          }

          pendingRequest.ackRetriesAttempted = (pendingRequest.ackRetriesAttempted ?? 0) + 1;
          noteBridgeAckRetryAttempt("rest");
          if (logger.isLevelEnabled("debug")) {
            logger.debug("rpc_request_ack_retry_emit", {
              requestId: pendingRequest.primaryRequestId,
              attempt: pendingRequest.ackRetriesAttempted,
              socketId: registeredAgentSocketId,
            });
          }
          liveAgentSocket.emit(socketEvents.rpcRequest, wireFrame);

          if (
            !pendingRequest.acked &&
            (pendingRequest.ackRetriesAttempted ?? 0) < env.socketAgentAckMaxRetries &&
            isPendingRequestStillRegistered()
          ) {
            scheduleAckRetry(wireFrame);
          }
        }, env.socketAgentAckTimeoutMs);
        pendingRequest.ackRetryTimer.unref?.();
      };

      const responsePromise = new Promise<unknown>((resolve, reject) => {
        const rejectOnce = (error: Error): void => {
          if (pendingSettled) {
            return;
          }
          pendingSettled = true;
          if (pendingSignalListener) {
            input.signal?.removeEventListener("abort", pendingSignalListener);
          }
          readCancellation.cancel();
          finalizePendingLatencyTrace(error);
          reject(error);
        };

        const resolveOnce = (payload: unknown): void => {
          if (pendingSettled) {
            return;
          }
          pendingSettled = true;
          if (pendingSignalListener) {
            input.signal?.removeEventListener("abort", pendingSignalListener);
          }
          resolve(payload);
        };

        const timeoutHandle = setTimeout(
          () => {
            // When SOCKET_AGENT_ACK_* is enabled, eligible commands may already have
            // been re-emitted via scheduleAckRetry before this terminal timeout.
            // Timeout remains the final safeguard after ack retries are exhausted.
            const hadAck = pendingRequest.acked;
            clearPendingRegistration();
            const existingStream = getActiveStreamRouteByRequestId(pendingRequest.primaryRequestId);
            if (existingStream && existingStream.agentSocketId === registeredAgentSocketId) {
              removeActiveStreamRoute(existingStream, { restMaterialize: "detach" });
            }
            if (!hadAck) {
              if (
                ackRetryEligible &&
                (pendingRequest.ackRetriesAttempted ?? 0) >= env.socketAgentAckMaxRetries
              ) {
                noteBridgeAckRetryExhausted("rest");
              }
              logger.info("rpc_timeout_without_ack", {
                requestId: pendingRequest.primaryRequestId,
                socketId: registeredAgentSocketId,
              });
            }
            registerAgentFailure(input.agentId, "rest");
            rejectOnce(serviceUnavailable("Timed out waiting for agent response"));
          },
          remainingActionIoWaitMs(command, timeoutMs, dispatchWallStart),
        );

        const restStreamAggregate =
          input.streamHandlers === undefined &&
          !isBatchCommand(command) &&
          command.method === "sql.execute" &&
          correlationIds.length === 1;

        pendingRequest = {
          primaryRequestId: requestId,
          jsonRpcMethod: method,
          guardedQuery: !isBatchCommand(command) && isGuardedQuery(command),
          actionIoExpectation: captureActionIoExpectation(command),
          actionIoBatch: captureActionIoBatch(command),
          correlationIds,
          socketId: registeredAgentSocketId,
          agentId: input.agentId,
          createdAtMs: Date.now(),
          resolve: resolveOnce,
          reject: rejectOnce,
          timeoutHandle,
          ...(!isBatchCommand(command) &&
          command.method === "sql.execute" &&
          input.streamHandlers &&
          correlationIds.length === 1
            ? { streamHandlers: input.streamHandlers }
            : {}),
          ...(restStreamAggregate ? { restStreamAggregate: true } : {}),
          ...(restStreamAggregate ? { onStreamMaterializeStarted: releaseAgentSlot } : {}),
          ...(input.latencyTrace ? { latencyTrace: input.latencyTrace } : {}),
          acked: false,
          ackRetriesAttempted: 0,
        };

        if (
          !tryRegisterRestPendingRequest(
            pendingRequest,
            hasActiveStreamRouteForRequestId,
            hasRelayRequestRoute,
          )
        ) {
          clearTimeout(timeoutHandle);
          rejectOnce(badRequest("A request with this JSON-RPC id is already pending"));
          return;
        }
        pendingRegistered = true;

        pendingSignalListener = () => {
          clearPendingRegistration();
          const existingStream = getActiveStreamRouteByRequestId(pendingRequest.primaryRequestId);
          if (existingStream && existingStream.agentSocketId === registeredAgentSocketId) {
            removeActiveStreamRoute(existingStream, { restMaterialize: "detach" });
          }
          rejectOnce(serviceUnavailable("HTTP request aborted by client"));
        };

        if (input.signal) {
          input.signal.addEventListener("abort", pendingSignalListener, { once: true });
          if (input.signal.aborted) {
            pendingSignalListener();
            return;
          }
        }
      });
      void responsePromise.catch(() => undefined);

      if (pendingSettled) {
        await responsePromise;
        throw serviceUnavailable("HTTP request aborted by client");
      }

      const tQueuePending = performance.now();
      try {
        rawReleaseAgentSlot = await actionIoReadCapacity.acquire({
          command,
          agentId: input.agentId,
          signal: actionIoQueueSignal(command, timeoutMs, dispatchWallStart, input.signal),
          configuredLimit: env.socketRestAgentMaxInflight,
          acquireControl: (signal) => acquireRestAgentDispatchSlot(input.agentId, signal),
        });
      } catch (error: unknown) {
        clearPendingRegistration();
        if (!pendingSettled) {
          pendingRequest.reject(
            error instanceof Error
              ? error
              : serviceUnavailable("Failed to acquire agent dispatch slot"),
          );
        }
        throw error;
      }
      input.latencyTrace?.addPhaseMs("queue_wait_ms", performance.now() - tQueuePending);

      try {
        if (pendingSettled) {
          await responsePromise;
          throw serviceUnavailable("Request already settled before dispatch");
        }
        let wireFrame: PayloadFrameEnvelope;
        try {
          const clockBudget = await probeActionIoClock(
            command,
            agentRegistry.getCapabilitiesByAgentId(input.agentId),
            agentSocket,
            () => Math.min(timeoutMs, 30000) - (performance.now() - dispatchWallStart),
            input.signal,
          );
          const tEncPending = performance.now();
          wireFrame = await encodePayloadFrameBridge(
            applyActionIoDeadline(
              command,
              commandPayload,
              remainingActionIoWaitMs(command, timeoutMs, dispatchWallStart),
              Date.now(),
              clockBudget ? { ...clockBudget } : undefined,
            ),
            {
              requestId,
              omitTraceId: true,
              ...payloadFrameEncodeOpts,
            },
          );
          input.latencyTrace?.addPhaseMs("encode_ms", performance.now() - tEncPending);
        } catch (error: unknown) {
          clearPendingRegistration();
          registerAgentFailure(input.agentId, "rest");
          if (!pendingSettled) {
            pendingRequest.reject(
              error instanceof Error ? error : serviceUnavailable("Failed to encode rpc:request"),
            );
          }
          throw error instanceof Error ? error : serviceUnavailable("Failed to encode rpc:request");
        }

        // A queued read may have lost its publication or access while waiting.
        if (input.authorizeDataset && !pendingSettled) {
          try {
            await input.authorizeDataset();
          } catch (error) {
            clearPendingRegistration();
            if (!pendingSettled) pendingRequest.reject(serviceUnavailable("Dataset access lost"));
            throw error;
          }
        }
        // Both capacity acquisition and encoding can outlive the pending entry.
        if (pendingSettled) {
          await responsePromise;
          throw serviceUnavailable("Request already settled before dispatch");
        }
        if (input.signal?.aborted) {
          clearPendingRegistration();
          const abortError = serviceUnavailable("HTTP request aborted by client");
          if (!pendingSettled) {
            pendingRequest.reject(abortError);
          }
          throw abortError;
        }

        try {
          const tEmitPending = performance.now();
          if (requiresLiveCommandCapability(command)) {
            if (
              agentRegistry.getSocketIdByAgentId(input.agentId) !== registeredAgentSocketId ||
              !agentRegistry.getProtocolReadiness(input.agentId).ready
            ) {
              throw capabilityUnavailable("conexão autenticada", "session_changed");
            }
            assertCommandTransport(command, agentRegistry.getCapabilitiesByAgentId(input.agentId));
          }
          assertActionIoDeadline(command, timeoutMs, dispatchWallStart);
          operationEmitted = (Array.isArray(command) ? command : [command]).some(
            (c) => c.method === "sql.operation.execute" || isProtectedBatch(c),
          );
          actionEmitted = (Array.isArray(command) ? command : [command]).some((c) =>
            isActionMutationMethod(c.method),
          );

          readCancellation.markDispatched();
          markRegistrationFrame(input.command, wireFrame);
          pendingRequest.dispatched = true;
          commandEmitted = true;
          agentSocket.emit(socketEvents.rpcRequest, wireFrame);
          const emitEndedPending = performance.now();
          input.latencyTrace?.markEmitComplete(emitEndedPending - tEmitPending, emitEndedPending);
          scheduleAckRetry(wireFrame);
        } catch (error: unknown) {
          clearPendingRegistration();
          const existingStream = getActiveStreamRouteByRequestId(requestId);
          if (existingStream && existingStream.agentSocketId === registeredAgentSocketId) {
            removeActiveStreamRoute(existingStream, { restMaterialize: "detach" });
          }
          registerAgentFailure(input.agentId, "rest", error);
          const emitError =
            error instanceof Error ? error : serviceUnavailable("Failed to emit rpc:request");
          if (!pendingSettled) {
            pendingRequest.reject(emitError);
          }
          throw emitError;
        }

        const response = await responsePromise;
        rememberCompletedBridgeCommand({
          agentId: input.agentId,
          command,
        });

        if (!isBatchCommand(command) && command.method === "agent.getHealth") {
          noteAgentHealthRpcResponse(response);
        }

        metricOutcome = "success";
        return {
          requestId,
          response,
        };
      } finally {
        releaseAgentSlot();
      }
    } catch (error: unknown) {
      if (metricOutcome === "error") {
        const message = error instanceof Error ? error.message : "";
        if (input.signal?.aborted === true || message.includes("aborted")) {
          metricOutcome = "abort";
        } else if (message.includes("Timed out") || message.includes("timed out")) {
          metricOutcome = "timeout";
        }
      }
      if (operationEmitted) {
        throw new AppError(
          "SQL operation delivery is uncertain; query sql.operation.get before reconciliation.",
          {
            statusCode: 503,
            code: "SQL_OPERATION_OUTCOME_UNKNOWN",
            details: sqlOutcomeUnknown,
          },
        );
      }
      if (actionEmitted) {
        throw new AppError("Action delivery is uncertain; reconcile before another execution.", {
          statusCode: 503,
          code: "ACTION_OUTCOME_UNKNOWN",
          details: {
            ...actionOutcomeUnknown,
            hint: "Reconcile input using agent.action.getInputStatus; reconcile execution using agent.action.getExecution or agent.action.findExecution. Do not resend automatically.",
          },
        });
      }
      if (
        commandEmitted &&
        error instanceof AppError &&
        error.statusCode === 503 &&
        error.code === "SERVICE_UNAVAILABLE" &&
        error.details !== commandOutcomeUnknown
      ) {
        throw new AppError(error.message, {
          statusCode: 503,
          code: error.code,
          details: commandOutcomeUnknown,
        });
      }
      throw error;
    } finally {
      observeBridgeRpcMethod({
        channel,
        method,
        outcome: metricOutcome,
        elapsedMs: performance.now() - dispatchWallStart,
      });
    }
  };
};
