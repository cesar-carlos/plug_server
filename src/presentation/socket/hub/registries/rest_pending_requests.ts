import type { ActionIoBatchExpectation } from "../../../../shared/validators/action_io_response_expectation";
import type { ActionIoResponseExpectation } from "../../../../shared/validators/action_io_response_expectation";
import type { BridgeLatencyTraceSession } from "../../../../application/services/bridge_latency_trace_builder";
import type { StreamChunkMetadata } from "../relay/stream_chunk_metadata";
import type { RelayChunkRawForward } from "../relay/relay_stream_flow_state";

export interface StreamEventHandlers {
  readonly consumerSocketId: string;
  readonly conversationId?: string;
  readonly mode?: "legacy" | "relay";
  /** Checks expanded budgets before allocating columnar row maps. */
  readonly admitNormalizedChunk?: (rowCount: number, expandedBytes: number) => boolean;
  /**
   * `rawForward` carries the agent's original decoded frame bytes so the relay
   * drain can forward them unchanged (skipping a re-`JSON.stringify` + gzip).
   * Only the agent-inbound relay chunk path supplies it; server-built chunks
   * (REST materialize) omit it and are re-encoded from the record.
   */
  readonly onChunk: (
    payload: Record<string, unknown>,
    metadata?: StreamChunkMetadata,
    rawForward?: RelayChunkRawForward,
  ) => void;
  readonly onComplete: (
    payload: Record<string, unknown>,
    rawForward?: RelayChunkRawForward,
  ) => void;
}

export interface PendingRequest {
  readonly actionIoBatch?: readonly ActionIoBatchExpectation[];
  readonly jsonRpcMethod?: string;
  readonly guardedQuery?: boolean;
  readonly actionIoExpectation?: ActionIoResponseExpectation;
  readonly primaryRequestId: string;
  readonly correlationIds: readonly string[];
  readonly socketId: string;
  readonly agentId: string;
  readonly createdAtMs: number;
  readonly resolve: (payload: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timeoutHandle: NodeJS.Timeout;
  readonly streamHandlers?: StreamEventHandlers;
  /** When true (REST bridge, single `sql.execute`), defer HTTP resolve until stream is merged via pull+chunks+complete. */
  readonly restStreamAggregate?: boolean;
  /**
   * Invoked exactly once when the agent's first `rpc:response` arrives carrying
   * a `stream_id` and the request has been promoted to a streaming materialization.
   * Lets the dispatcher release its per-agent inflight slot early so other REST
   * commands to the same agent are not blocked by a long-running stream. The
   * stream itself is then bounded by `SOCKET_RELAY_MAX_ACTIVE_STREAMS` etc.
   */
  readonly onStreamMaterializeStarted?: () => void;
  readonly latencyTrace?: BridgeLatencyTraceSession;
  /** A pending entry can exist while waiting for dispatch capacity. */
  dispatched?: boolean;
  /** Failed completion before any rows. Only a correlated RPC error may follow. */
  earlyStreamFailed?: boolean;
  acked: boolean;
  ackRetryTimer?: NodeJS.Timeout | undefined;
  ackRetriesAttempted?: number | undefined;
}

const pendingByCorrelationId = new Map<string, PendingRequest>();
let logicalPendingCount = 0;
export const hasPendingRestForAgent = (id: string): boolean => {
  for (const pending of pendingByCorrelationId.values()) if (pending.agentId === id) return true;
  return false;
};

export const registerRestPendingRequest = (pending: PendingRequest): void => {
  for (const requestId of pending.correlationIds) {
    const existing = pendingByCorrelationId.get(requestId);
    if (existing && existing !== pending) {
      throw new Error("REST pending correlation id is already registered");
    }
  }

  const isAlreadyRegistered = pending.correlationIds.some(
    (requestId) => pendingByCorrelationId.get(requestId) === pending,
  );
  for (const requestId of pending.correlationIds) {
    pendingByCorrelationId.set(requestId, pending);
  }
  if (!isAlreadyRegistered) {
    logicalPendingCount += 1;
  }
};

export const cancelRestAckRetry = (pending: PendingRequest): void => {
  if (pending.ackRetryTimer !== undefined) {
    clearTimeout(pending.ackRetryTimer);
    delete pending.ackRetryTimer;
  }
};

export const clearRestPendingRequest = (pending: PendingRequest): void => {
  cancelRestAckRetry(pending);
  let removed = false;
  for (const requestId of pending.correlationIds) {
    const existing = pendingByCorrelationId.get(requestId);
    if (existing === pending) {
      pendingByCorrelationId.delete(requestId);
      removed = true;
    }
  }

  if (removed) {
    logicalPendingCount = Math.max(0, logicalPendingCount - 1);
  }
};

export const findRestPendingRequestByIds = (
  socketId: string,
  ids: readonly string[],
): PendingRequest | null => {
  for (const id of ids) {
    const pending = pendingByCorrelationId.get(id);
    if (pending && pending.socketId === socketId) {
      return pending;
    }
  }
  return null;
};

export const getRestPendingRequestByCorrelationId = (
  correlationId: string,
): PendingRequest | undefined => pendingByCorrelationId.get(correlationId);

export const hasRestPendingCorrelationId = (correlationId: string): boolean =>
  pendingByCorrelationId.has(correlationId);

export const tryRegisterRestPendingRequest = (
  pending: PendingRequest,
  hasActiveStreamRouteForRequestId: (requestId: string) => boolean,
  hasRelayRequestRoute: (requestId: string) => boolean,
): boolean => {
  for (const requestId of pending.correlationIds) {
    const existing = pendingByCorrelationId.get(requestId);
    if (existing && existing !== pending) {
      return false;
    }
    if (hasActiveStreamRouteForRequestId(requestId) || hasRelayRequestRoute(requestId)) {
      return false;
    }
  }

  registerRestPendingRequest(pending);
  return true;
};

export const getRestPendingRequestCount = (): number => logicalPendingCount;

/** Invokes `fn` once per distinct `PendingRequest` (map may alias the same object under several correlation ids). */
export const forEachUniqueRestPendingRequest = (fn: (pending: PendingRequest) => void): void => {
  const seen = new Set<PendingRequest>();
  for (const pending of pendingByCorrelationId.values()) {
    if (!seen.has(pending)) {
      seen.add(pending);
      fn(pending);
    }
  }
};

export const resetRestPendingRequestsStore = (): void => {
  forEachUniqueRestPendingRequest((pending) => {
    if (pending.ackRetryTimer !== undefined) {
      clearTimeout(pending.ackRetryTimer);
      pending.ackRetryTimer = undefined;
    }
    clearTimeout(pending.timeoutHandle);
  });
  pendingByCorrelationId.clear();
  logicalPendingCount = 0;
};
