import { serviceUnavailable } from "../../../../shared/errors/http_errors";
import { AgentResponseInterruptedError } from "../../../../shared/errors/agent_disconnected_before_dispatch.error";
import { commandLogRef } from "../../../../shared/utils/agent_command_diagnostics";
import { logger } from "../../../../shared/utils/logger";
import type {
  ConversationCloseReason,
  RelayConversation,
} from "../registries/conversation_registry";
import {
  getActiveStreamRouteByRequestId,
  listActiveStreamRequestIdsForConversation,
  listStreamRequestIdsForAgent,
  listStreamRequestIdsForConsumer,
  removeActiveStreamRoute,
  resetActiveStreamRegistry,
} from "../registries/active_stream_registry";
import {
  registerAgentFailure,
  resetRelayHubHealthAndMetrics,
  stopRelayHubMetricsLogger,
} from "./bridge_relay_health_metrics";
import { resetRelayAgentDispatchQueue } from "./relay_agent_dispatch_queue";
import { resetRestAgentDispatchQueue } from "./rest_agent_dispatch_queue";
import { restSqlStreamMaterializeReset } from "./rest_sql_stream_materialize";
import type { PendingRequest } from "../registries/rest_pending_requests";
import {
  clearRestPendingRequest,
  forEachUniqueRestPendingRequest,
  resetRestPendingRequestsStore,
} from "../registries/rest_pending_requests";
import {
  clearRelayIdempotencyForConversation,
  resetRelayIdempotencyStore,
  stopRelayIdempotencyCleanupTimer,
} from "../registries/relay_idempotency_store";
import { resetRelayOutboundQueueState } from "./relay_outbound_queue";
import { resetRelayStreamFlowState } from "./relay_stream_flow_state";
import { resetRelayStreamDrainSchedulerStateForTests } from "./relay_stream_drain_scheduler";
import { notifyConsumersForAgentRelayDisconnect } from "./relay_agent_disconnect_notify";
import { getRelayConsumerEmit } from "./relay_consumer_emit";
import { resetRelayTimeoutTombstonesForTests } from "./relay_timeout_tombstone";
import {
  getRelayRequestRoute,
  listRelayRequestIdsForAgent,
  listRelayRequestIdsForConsumer,
  listRelayRequestIdsForConversation,
  removeRelayRequestRoute,
  resetRelayRequestRegistry,
} from "../registries/relay_request_registry";

export const cleanupConsumerStreamSubscriptions = (consumerSocketId: string): void => {
  const streamIds = listStreamRequestIdsForConsumer(consumerSocketId);
  for (const requestId of streamIds) {
    const route = getActiveStreamRouteByRequestId(requestId);
    if (!route || route.consumerSocketId !== consumerSocketId) {
      continue;
    }
    if (route.mode === "relay") {
      removeRelayRequestRoute(route.requestId);
    }
    removeActiveStreamRoute(route);
  }

  const relayIds = listRelayRequestIdsForConsumer(consumerSocketId);
  for (const requestId of relayIds) {
    removeRelayRequestRoute(requestId);
  }
};

export const cleanupAgentStreamSubscriptions = (agentSocketId: string): void => {
  const emitToConsumer = getRelayConsumerEmit();
  const notifiedRequestIds = emitToConsumer
    ? notifyConsumersForAgentRelayDisconnect(agentSocketId, emitToConsumer)
    : new Set<string>();

  const streamIds = listStreamRequestIdsForAgent(agentSocketId);
  for (const requestId of streamIds) {
    const route = getActiveStreamRouteByRequestId(requestId);
    if (!route || route.agentSocketId !== agentSocketId) {
      continue;
    }
    if (notifiedRequestIds.has(requestId)) {
      continue;
    }
    if (route.mode === "relay") {
      removeRelayRequestRoute(route.requestId);
    }
    removeActiveStreamRoute(route);
  }

  const relayAgentIds = listRelayRequestIdsForAgent(agentSocketId);
  for (const requestId of relayAgentIds) {
    const route = getRelayRequestRoute(requestId);
    if (!route || route.agentSocketId !== agentSocketId) {
      continue;
    }
    registerAgentFailure(route.agentId, "relay");
    removeRelayRequestRoute(requestId);
  }
};

export const cleanupPendingRequestsForAgentSocket = (agentSocketId: string): number => {
  const uniquePending = new Set<PendingRequest>();
  let cleaned = 0;

  forEachUniqueRestPendingRequest((pending) => {
    if (pending.socketId === agentSocketId) {
      uniquePending.add(pending);
    }
  });

  for (const pending of uniquePending) {
    clearTimeout(pending.timeoutHandle);
    clearRestPendingRequest(pending);
    const existingStream = getActiveStreamRouteByRequestId(pending.primaryRequestId);
    if (existingStream && existingStream.agentSocketId === agentSocketId) {
      removeActiveStreamRoute(existingStream, { restMaterialize: "detach" });
    }
    registerAgentFailure(pending.agentId, "rest");
    pending.reject(
      pending.dispatched
        ? new AgentResponseInterruptedError()
        : serviceUnavailable("Agent disconnected before dispatch"),
    );
    // ACK is transport receipt, never proof of process completion or permission to replay.
    logger.warn("agent_pending_request_disconnected", {
      rpcRef: commandLogRef("rpc", pending.primaryRequestId),
      agentRef: commandLogRef("agent", pending.agentId),
      socketRef: commandLogRef("socket", agentSocketId),
      method: pending.jsonRpcMethod ?? "unknown",
      acked: pending.acked,
    });
    cleaned += 1;
  }

  return cleaned;
};

export const buildRelayConversationEndedPayload = (
  conversationId: string,
  reason: ConversationCloseReason,
): {
  success: true;
  conversationId: string;
  requestId: string;
  reason: ConversationCloseReason;
} => ({
  success: true,
  conversationId,
  requestId: conversationId,
  reason,
});

export const finalizeConversationsClosedByConsumerDisconnect = (
  conversations: readonly Pick<RelayConversation, "conversationId" | "agentSocketId">[],
  notifyAgent?: (conversation: Pick<RelayConversation, "conversationId" | "agentSocketId">) => void,
): void => {
  for (const conversation of conversations) {
    cleanupConversationStreamSubscriptions(conversation.conversationId);
    notifyAgent?.(conversation);
  }
};

export const finalizeExpiredConversations = (
  conversations: readonly Pick<
    RelayConversation,
    "conversationId" | "consumerSocketId" | "agentSocketId"
  >[],
  notifyConsumer?: (
    conversation: Pick<RelayConversation, "conversationId" | "consumerSocketId" | "agentSocketId">,
  ) => void,
  notifyAgent?: (
    conversation: Pick<RelayConversation, "conversationId" | "consumerSocketId" | "agentSocketId">,
  ) => void,
): void => {
  for (const conversation of conversations) {
    cleanupConversationStreamSubscriptions(conversation.conversationId);
    clearRelayIdempotencyForConversation(conversation.conversationId);
    notifyConsumer?.(conversation);
    notifyAgent?.(conversation);
  }
};

export const cleanupConversationStreamSubscriptions = (conversationId: string): void => {
  const streamRequestIds = listActiveStreamRequestIdsForConversation(conversationId);
  for (const requestId of streamRequestIds) {
    const route = getActiveStreamRouteByRequestId(requestId);
    if (!route) {
      continue;
    }
    if (route.mode === "relay") {
      removeRelayRequestRoute(route.requestId);
    }
    removeActiveStreamRoute(route);
  }

  const relayRequestIds = listRelayRequestIdsForConversation(conversationId);
  for (const requestId of relayRequestIds) {
    removeRelayRequestRoute(requestId);
  }

  clearRelayIdempotencyForConversation(conversationId);
};

/**
 * Resets all bridge registries and timers that live outside Socket.IO namespace handles.
 * Call from `rpc_bridge.resetSocketBridgeState` after clearing agent/consumer namespace refs.
 */
export const resetRpcBridgeMutableStores = (): void => {
  const resetError = serviceUnavailable("Socket bridge has been reset");
  forEachUniqueRestPendingRequest((pending) => {
    clearTimeout(pending.timeoutHandle);
    pending.reject(resetError);
  });
  resetRestPendingRequestsStore();

  resetRelayRequestRegistry();

  resetActiveStreamRegistry();
  resetRelayIdempotencyStore();
  resetRelayStreamFlowState();
  resetRelayStreamDrainSchedulerStateForTests();
  resetRelayOutboundQueueState();
  resetRelayTimeoutTombstonesForTests();
  restSqlStreamMaterializeReset();
  resetRelayHubHealthAndMetrics();
  resetRestAgentDispatchQueue(serviceUnavailable("REST agent queue has been reset"));
  resetRelayAgentDispatchQueue(serviceUnavailable("Relay agent queue has been reset"));

  stopRelayHubMetricsLogger();
  stopRelayIdempotencyCleanupTimer();
};
