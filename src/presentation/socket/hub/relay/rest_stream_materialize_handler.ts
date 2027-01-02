import {
  appendSqlStreamChunkRows,
  countSqlExecuteResultRowsInEnvelope,
  countSqlStreamChunkRows,
  SqlStreamIntegrityError,
  SqlStreamSequence,
  mergeSqlStreamRpcResponseWithOwnedRows,
} from "../../../../application/agent_commands/merge_sql_stream_rpc_response";
import { env } from "../../../../shared/config/env";
import { serviceUnavailable } from "../../../../shared/errors/http_errors";
import { agentRegistry } from "../registries/agent_registry";
import {
  countOpenStreamRoutesForAgent,
  getActiveStreamRouteByRequestId,
  removeActiveStreamRoute,
  settleRestMaterializeSuccess,
  upsertActiveStreamRoute,
  type ActiveStreamRoute,
  type RestMaterializeStreamState,
} from "../registries/active_stream_registry";
import {
  observeAgentLatency,
  registerAgentFailure,
  registerAgentSuccess,
  relayMetrics,
} from "./bridge_relay_health_metrics";
import {
  REST_STREAM_AGGREGATE_CONSUMER_ID,
  restSqlStreamMaterializeConsumeChunk,
  restSqlStreamMaterializeSeedCredits,
} from "./rest_sql_stream_materialize";
import {
  cancelRestAckRetry,
  clearRestPendingRequest,
  type PendingRequest,
  type StreamEventHandlers,
} from "../registries/rest_pending_requests";
import {
  resolveStreamChunkOriginalSizeBytes,
  type StreamChunkMetadata,
} from "./stream_chunk_metadata";

export interface RestStreamMaterializeParams {
  readonly socketId: string;
  readonly pendingRequest: PendingRequest;
  readonly decoded?: { readonly data: unknown; readonly frame: { readonly originalSize: number } };
  readonly streamId: string;
  readonly emitRpcStreamPullForRoute: (route: ActiveStreamRoute, windowSize: number) => void;
}

/**
 * Materializes a deferred REST SQL stream into a single aggregated response.
 *
 * The first verified frame reserves capacity. Early rows share the normal accumulator,
 * deadline and pull window. Only the matching response can release the dispatch
 * slot and authorize merging, even if completion was already received.
 */
export const startRestStreamMaterialization = (params: RestStreamMaterializeParams): void => {
  const { socketId, pendingRequest, decoded, streamId, emitRpcStreamPullForRoute } = params;
  let initialJson: unknown = decoded?.data;
  let terminal: Record<string, unknown> | undefined;
  const timeoutHandle = pendingRequest.timeoutHandle;
  const resolveOnce = pendingRequest.resolve;
  const rejectOnce = (error: Error): void => {
    clearRestPendingRequest(pendingRequest);
    pendingRequest.reject(error);
  };
  const primaryRequestId = pendingRequest.primaryRequestId;
  let streamedRows: unknown[] = [];
  // The requested window is the configured REST size. The resolver still clamps
  // it to the agent and hub maxima.
  const pullWindow = agentRegistry.resolveStreamPullWindow(
    pendingRequest.agentId,
    env.socketRestStreamPullWindowSize,
    env.socketRestStreamPullWindowSize,
  );
  // An unconfirmed stream must remain bounded even with legacy zero (unlimited) settings.
  const materializeMaxRows = env.socketRestSqlStreamMaterializeMaxRows || (decoded ? 0 : 1_000_000);
  const materializeMaxChunks =
    env.socketRestSqlStreamMaterializeMaxChunks || (decoded ? 0 : 100_000);
  const materializeMaxBytes =
    env.socketRestSqlStreamMaterializeMaxBytes || (decoded ? 0 : 256 * 1024 * 1024);
  const effectivePolicy = agentRegistry.resolveEffectiveDispatchPolicy(pendingRequest.agentId);
  if (countOpenStreamRoutesForAgent(socketId) >= effectivePolicy.maxConcurrentStreams) {
    relayMetrics.restMaterializeActiveStreamLimitExceeded += 1;
    registerAgentFailure(pendingRequest.agentId, "rest");
    clearTimeout(pendingRequest.timeoutHandle);
    clearRestPendingRequest(pendingRequest);
    pendingRequest.reject(
      serviceUnavailable(
        `Agent active stream capacity reached (${effectivePolicy.maxConcurrentStreams})`,
      ),
    );
    return;
  }
  let aggregatedRowCount = countSqlExecuteResultRowsInEnvelope(initialJson);
  let aggregatedByteCount = 0;
  const sequence = new SqlStreamSequence();
  if (materializeMaxBytes > 0) {
    aggregatedByteCount = decoded?.frame.originalSize ?? 0;
  }

  if (materializeMaxRows > 0 && aggregatedRowCount > materializeMaxRows) {
    relayMetrics.restMaterializeRowLimitExceeded += 1;
    registerAgentFailure(pendingRequest.agentId, "rest");
    clearTimeout(pendingRequest.timeoutHandle);
    clearRestPendingRequest(pendingRequest);
    pendingRequest.reject(
      serviceUnavailable(
        "REST SQL stream materialization would exceed configured row limit (use Socket bridge for large streams)",
      ),
    );
    return;
  }

  const restMaterializeState: RestMaterializeStreamState = {
    openedEarly: !decoded,
    settled: false,
    timeoutHandle,
    reject: rejectOnce,
    agentId: pendingRequest.agentId,
  };

  const rejectStream = (message: string): void => {
    registerAgentFailure(pendingRequest.agentId, "rest");
    const route = getActiveStreamRouteByRequestId(primaryRequestId);
    if (route) removeActiveStreamRoute(route, { restMaterialize: "detach" });
    rejectOnce(serviceUnavailable(message));
  };

  const admitNormalizedChunk = (chunkRows: number, chunkBytes: number): boolean => {
    const limit =
      materializeMaxChunks > 0 && sequence.count >= materializeMaxChunks
        ? "chunk"
        : materializeMaxRows > 0 && aggregatedRowCount + chunkRows > materializeMaxRows
          ? "row"
          : materializeMaxBytes > 0 && aggregatedByteCount + chunkBytes > materializeMaxBytes
            ? "byte"
            : null;
    if (limit === null) return true;
    const counters = {
      chunk: "restMaterializeChunkLimitExceeded",
      row: "restMaterializeRowLimitExceeded",
      byte: "restMaterializeByteLimitExceeded",
    } as const;
    relayMetrics[counters[limit]] += 1;
    rejectStream(
      `REST SQL stream materialization exceeded configured ${limit} limit (use Socket bridge for large streams)`,
    );
    return false;
  };

  const replenishWindow = (): void => {
    const route = getActiveStreamRouteByRequestId(primaryRequestId);
    if (route) emitRpcStreamPullForRoute(route, pullWindow);
  };

  const confirm = (data: unknown, bytes: number): void => {
    const rows = countSqlExecuteResultRowsInEnvelope(data);
    if (materializeMaxRows && aggregatedRowCount + rows > materializeMaxRows) {
      relayMetrics.restMaterializeRowLimitExceeded++;
      rejectStream("REST SQL stream materialization exceeded configured row limit");
      return;
    }
    if (materializeMaxBytes && aggregatedByteCount + bytes > materializeMaxBytes) {
      relayMetrics.restMaterializeByteLimitExceeded++;
      rejectStream("REST SQL stream materialization exceeded configured byte limit");
      return;
    }
    aggregatedRowCount += rows;
    aggregatedByteCount += bytes;
    initialJson = data;
    delete restMaterializeState.confirmResponse;
    promote();
    if (terminal) {
      streamHandlers.onComplete(terminal);
      const route = getActiveStreamRouteByRequestId(primaryRequestId);
      if (route) removeActiveStreamRoute(route);
    }
  };
  const promote = (): void => {
    registerAgentSuccess(pendingRequest.agentId, "rest");
    observeAgentLatency(pendingRequest.agentId, Date.now() - pendingRequest.createdAtMs);
    clearRestPendingRequest(pendingRequest);
    pendingRequest.onStreamMaterializeStarted?.();
  };
  const streamHandlers: StreamEventHandlers = {
    consumerSocketId: REST_STREAM_AGGREGATE_CONSUMER_ID,
    mode: "legacy",
    admitNormalizedChunk,
    onChunk: (payload, metadata?: StreamChunkMetadata) => {
      if (restMaterializeState.settled) return;
      if (terminal) return rejectStream("SQL stream chunk after completion");
      const chunkRows = countSqlStreamChunkRows(payload);
      const chunkBytes =
        materializeMaxBytes > 0 ? resolveStreamChunkOriginalSizeBytes(payload, metadata, 0) : 0;
      if (!admitNormalizedChunk(chunkRows, chunkBytes)) return;
      if (!sequence.accept(payload)) {
        rejectStream("Invalid SQL stream chunk sequence");
        return;
      }
      if (materializeMaxBytes > 0) aggregatedByteCount += chunkBytes;

      aggregatedRowCount += chunkRows;
      appendSqlStreamChunkRows(streamedRows, payload);
      restSqlStreamMaterializeConsumeChunk(primaryRequestId, pullWindow, replenishWindow);
    },
    onComplete: (payload) => {
      if (restMaterializeState.settled) return;
      if (restMaterializeState.confirmResponse) {
        if (terminal) return rejectStream("Duplicate SQL stream completion");
        terminal = { total_rows: payload.total_rows, terminal_status: payload.terminal_status };
        return;
      }
      const active = getActiveStreamRouteByRequestId(primaryRequestId);
      if (active) {
        settleRestMaterializeSuccess(active);
      } else {
        restMaterializeState.settled = true;
        clearTimeout(timeoutHandle);
      }
      try {
        if (payload.total_rows === undefined && payload.terminal_status === undefined) {
          throw new SqlStreamIntegrityError("SQL stream completion missing total_rows");
        }
        const completedRows = streamedRows;
        streamedRows = [];
        const merged = mergeSqlStreamRpcResponseWithOwnedRows(
          initialJson,
          completedRows,
          payload,
          sequence,
        );
        relayMetrics.restSqlStreamMaterializeCompleted += 1;
        relayMetrics.restSqlStreamMaterializeRowsMerged +=
          countSqlExecuteResultRowsInEnvelope(merged);
        pendingRequest.latencyTrace?.recordPendingResolveEnd();
        resolveOnce(merged);
      } catch (err) {
        const mergeError = err instanceof Error ? err : new Error("Failed to merge SQL stream");
        if (mergeError instanceof SqlStreamIntegrityError) {
          rejectOnce(serviceUnavailable(mergeError.message));
          return;
        }
        rejectOnce(mergeError);
      }
    },
  };

  if (!decoded) restMaterializeState.confirmResponse = confirm;
  const route = upsertActiveStreamRoute({
    requestId: primaryRequestId,
    agentSocketId: socketId,
    agentId: pendingRequest.agentId,
    streamHandlers,
    streamId,
    restMaterializeState,
  });
  if (decoded) {
    promote();
    restSqlStreamMaterializeSeedCredits(primaryRequestId, pullWindow);
    emitRpcStreamPullForRoute(route, pullWindow);
  } else {
    // The first accepted chunk consumes the unseeded window and triggers pull.
    // Completion without chunks never needs credit.
    // Cancel retries without manufacturing a transport ACK.
    cancelRestAckRetry(pendingRequest);
  }
};
