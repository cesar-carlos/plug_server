import { env } from "../../../../shared/config/env";
import { socketEvents } from "../../../../shared/constants/socket_events";
import { isRecord, toRequestId } from "../../../../shared/utils/rpc_types";
import { validatePayloadForEvent } from "../handshake/agent_inbound_contract_validation";
import { agentRegistry } from "../registries/agent_registry";
import {
  countOpenStreamRoutesForAgent,
  getActiveStreamRouteByRequestId,
  getActiveStreamRouteByStreamId,
  getActiveStreamRouteCount,
  upsertActiveStreamRoute,
} from "../registries/active_stream_registry";
import { getRelayRequestRoute, type RelayRequestRoute } from "../registries/relay_request_registry";
import { getRelayStreamPendingComplete } from "./relay_stream_flow_state";
import { createRelayStreamHandlers, type EmitToConsumerFn } from "./rpc_bridge_relay_stream";

export function admitRelaySqlFrame(input: {
  socketId: string;
  data: Record<string, unknown>;
  frameRequestId?: string | null | undefined;
  event: typeof socketEvents.rpcChunk | typeof socketEvents.rpcComplete;
  emitToConsumer: EmitToConsumerFn;
  reject: (socketId: string, requestId: string, reason: string) => void;
}): boolean {
  const { socketId, data, event, reject, emitToConsumer } = input;
  const frameId = toRequestId(input.frameRequestId);
  const bodyId = toRequestId(data.request_id);
  const requestId = frameId ?? bodyId;
  const streamId = toRequestId(data.stream_id);
  const owner = streamId ? getActiveStreamRouteByStreamId(streamId) : undefined;
  if (!requestId) return owner?.mode !== "relay";
  const relay = getRelayRequestRoute(requestId);
  const active = getActiveStreamRouteByRequestId(requestId);
  if (
    !relay ||
    relay.agentSocketId !== socketId ||
    !relay.dispatched ||
    relay.jsonRpcMethod !== "sql.execute"
  )
    return (
      (!owner || owner.mode !== "relay" || owner.requestId === bodyId) &&
      (!frameId ||
        frameId === bodyId ||
        !bodyId ||
        getActiveStreamRouteByRequestId(bodyId)?.mode !== "relay")
    );
  if (relay.guardedQuery || relay.timedOut || (relay.settled && (!active || relay.confirmStream)))
    return false;
  if (relay.settled) return (!frameId || frameId === bodyId) && active?.streamId === streamId;
  if (
    !streamId ||
    bodyId !== requestId ||
    (active &&
      (active.agentSocketId !== socketId ||
        active.streamId !== streamId ||
        !relay.confirmStream)) ||
    owner !== active ||
    getRelayStreamPendingComplete(requestId) ||
    (env.socketAgentInboundContractValidation !== "strict" &&
      validatePayloadForEvent(event, data) !== null)
  ) {
    reject(socketId, requestId, "Invalid early SQL stream frame");
    return false;
  }
  if (active) return true;
  if (relay.ackRetryTimer !== undefined) {
    clearTimeout(relay.ackRetryTimer);
    delete relay.ackRetryTimer;
  }
  const policy = agentRegistry.resolveEffectiveDispatchPolicy(relay.agentId);
  if (
    countOpenStreamRoutesForAgent(socketId) >= policy.maxConcurrentStreams ||
    getActiveStreamRouteCount() >= env.socketRelayMaxActiveStreams
  ) {
    reject(socketId, requestId, "SQL stream capacity exceeded");
    return false;
  }
  upsertActiveStreamRoute({
    requestId,
    agentSocketId: socketId,
    agentId: relay.agentId,
    streamId,
    streamHandlers: createRelayStreamHandlers(relay, emitToConsumer, (reason) =>
      reject(socketId, requestId, reason),
    ),
  });
  return true;
}

export function matchesEarlyRelayResponse(
  relay: RelayRequestRoute,
  data: unknown,
  frameId: string | null,
  streamId: string | null,
): boolean {
  if (!isRecord(data) || (frameId !== null && frameId !== relay.requestId)) return false;
  const id = toRequestId(data.id);
  if (id !== relay.requestId && !(relay.clientRequestIdEcho && id === relay.clientRequestId))
    return false;
  if (
    env.socketAgentInboundContractValidation !== "strict" &&
    validatePayloadForEvent(socketEvents.rpcResponse, data) !== null
  )
    return false;
  if (isRecord(data.error) && data.result === undefined) return true;
  return (
    !!streamId &&
    isRecord(data.result) &&
    data.error === undefined &&
    getActiveStreamRouteByRequestId(relay.requestId)?.streamId === streamId
  );
}
