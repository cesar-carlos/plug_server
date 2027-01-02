import { env } from "../../../../shared/config/env";
import { socketEvents } from "../../../../shared/constants/socket_events";
import { serviceUnavailable } from "../../../../shared/errors/http_errors";
import { isRecord, toRequestId } from "../../../../shared/utils/rpc_types";
import { validatePayloadForEvent } from "../handshake/agent_inbound_contract_validation";
import {
  getActiveStreamRouteByRequestId,
  getActiveStreamRouteByStreamId,
  removeActiveStreamRoute,
} from "../registries/active_stream_registry";
import {
  cancelRestAckRetry,
  clearRestPendingRequest,
  getRestPendingRequestByCorrelationId,
  type PendingRequest,
} from "../registries/rest_pending_requests";
import { registerAgentFailure } from "./bridge_relay_health_metrics";
import {
  startRestStreamMaterialization,
  type RestStreamMaterializeParams,
} from "./rest_stream_materialize_handler";

const rejectPending = (pending: PendingRequest): void => {
  const active = getActiveStreamRouteByRequestId(pending.primaryRequestId);
  if (active?.restMaterializeState && active.agentSocketId === pending.socketId)
    removeActiveStreamRoute(active, { restMaterialize: "detach" });
  clearTimeout(pending.timeoutHandle);
  clearRestPendingRequest(pending);
  registerAgentFailure(pending.agentId, "rest");
  pending.reject(serviceUnavailable("Invalid REST SQL stream correlation or frame"));
};

export const dispatchedRestSql = (
  socketId: string,
  requestId: string,
): PendingRequest | undefined => {
  const pending = getRestPendingRequestByCorrelationId(requestId);
  return pending?.socketId === socketId &&
    pending.primaryRequestId === requestId &&
    pending.dispatched === true &&
    pending.restStreamAggregate === true &&
    pending.jsonRpcMethod === "sql.execute" &&
    !pending.guardedQuery &&
    !pending.streamHandlers &&
    pending.correlationIds.length === 1
    ? pending
    : undefined;
};

// Never reserve memory by stream id alone. The normal route owns capacity,
// timeout, expanded byte accounting, ordering and cleanup from the first frame.
export function admitEarlyRestFrame(input: {
  socketId: string;
  data: Record<string, unknown>;
  frameRequestId?: string | null | undefined;
  event: typeof socketEvents.rpcChunk | typeof socketEvents.rpcComplete;
  pull: RestStreamMaterializeParams["emitRpcStreamPullForRoute"];
}): boolean {
  const { socketId, data, event, frameRequestId, pull } = input;
  const requestId = toRequestId(data.request_id);
  const candidate = requestId ?? toRequestId(frameRequestId);
  if (!candidate) return true;
  const route = getActiveStreamRouteByRequestId(candidate);
  // A response may arrive between chunks. Keep strict validation through
  // completion for this route even in compatibility modes.
  if (route && (route.agentSocketId !== socketId || !route.restMaterializeState?.openedEarly))
    return true;
  const pending = route ? undefined : dispatchedRestSql(socketId, candidate);
  if (!route && !pending) {
    const frameId = toRequestId(frameRequestId);
    if (frameId && frameId !== requestId && !getActiveStreamRouteByRequestId(frameId)) {
      const owner = dispatchedRestSql(socketId, frameId);
      if (owner) {
        rejectPending(owner);
        return false;
      }
    }
    return true;
  }
  const streamId = toRequestId(data.stream_id);
  if (
    pending?.earlyStreamFailed ||
    !requestId ||
    !streamId ||
    (frameRequestId != null && toRequestId(frameRequestId) !== requestId) ||
    (route && route.streamId !== streamId) ||
    getActiveStreamRouteByStreamId(streamId) !== route ||
    (env.socketAgentInboundContractValidation !== "strict" &&
      validatePayloadForEvent(event, data) !== null)
  ) {
    if (pending) rejectPending(pending);
    if (route?.restMaterializeState) {
      removeActiveStreamRoute(route, { restMaterialize: "detach" });
      registerAgentFailure(route.agentId, "rest");
      route.restMaterializeState.reject(
        serviceUnavailable("Invalid REST SQL stream correlation or frame"),
      );
    }
    return false;
  }
  // A refused stream has no rows to materialize. Retain only a failure bit
  // until the correlated error or the original deadline, even at capacity.
  if (
    pending &&
    event === socketEvents.rpcComplete &&
    (data.terminal_status === "aborted" || data.terminal_status === "error")
  ) {
    pending.earlyStreamFailed = true;
    cancelRestAckRetry(pending);
    return false;
  }
  if (pending)
    startRestStreamMaterialization({
      socketId,
      pendingRequest: pending,
      streamId,
      emitRpcStreamPullForRoute: pull,
    });
  return true;
}

export function handleEarlyRestResponse(
  pending: PendingRequest,
  decoded: NonNullable<RestStreamMaterializeParams["decoded"]>,
  frameId: string | null,
  streamId: string | null,
): boolean {
  if (!pending.restStreamAggregate) return false;
  const id = pending.primaryRequestId;
  const route = getActiveStreamRouteByRequestId(id);
  const confirm = route?.restMaterializeState?.confirmResponse;
  if (!confirm && !pending.earlyStreamFailed) {
    if (streamId && getActiveStreamRouteByStreamId(streamId)) {
      rejectPending(pending);
      return true;
    }
    return false;
  }
  const body = decoded.data;
  if (
    !isRecord(body) ||
    toRequestId(body.id) !== id ||
    (frameId !== null && frameId !== id) ||
    (env.socketAgentInboundContractValidation !== "strict" &&
      validatePayloadForEvent(socketEvents.rpcResponse, body) !== null)
  ) {
    rejectPending(pending);
    return true;
  }
  if (!confirm) {
    // The only early state without a route is a failed first completion.
    if (isRecord(body.error) && body.result === undefined && !streamId) return false;
    rejectPending(pending);
    return true;
  }
  if (body.error !== undefined) {
    // Preserve the original JSON-RPC failure but discard all provisional rows.
    removeActiveStreamRoute(route, { restMaterialize: "detach" });
    return false;
  }
  if (
    streamId !== route.streamId ||
    !isRecord(body.result) ||
    typeof body.result.stream_id !== "string" ||
    (body.result.rows !== undefined && !Array.isArray(body.result.rows))
  ) {
    rejectPending(pending);
    return true;
  }
  confirm(body, decoded.frame.originalSize);
  return true;
}
