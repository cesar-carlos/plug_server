import { vi } from "vitest";
import { createRpcBridgeRelayDispatch } from "../../../../../src/presentation/socket/hub/relay/rpc_bridge_dispatch_relay";
import { createRpcBridgeAgentInboundHandlers } from "../../../../../src/presentation/socket/hub/relay/rpc_bridge_agent_inbound";
import { agentRegistry } from "../../../../../src/presentation/socket/hub/registries/agent_registry";
import { conversationRegistry } from "../../../../../src/presentation/socket/hub/registries/conversation_registry";
export const CONSUMER_SOCKET_ID = "consumer-fp-1";
export const AGENT_SOCKET_ID = "agent-socket-fp-1";
export const AGENT_ID = "agent-fp-1";
export const CONVERSATION_ID = "conversation-fp-1";
/**
 * Wire dispatcher + inbound handlers together, returning the captured
 * sockets (agent emit + consumer emit) for assertions.
 */
export const wireHandlers = (): {
  readonly dispatchAgentSocketEmit: ReturnType<typeof vi.fn>;
  readonly emitToConsumer: ReturnType<typeof vi.fn>;
  readonly dispatchHandlers: ReturnType<typeof createRpcBridgeRelayDispatch>;
  readonly inboundHandlers: ReturnType<typeof createRpcBridgeAgentInboundHandlers>;
} => {
  const dispatchAgentSocketEmit = vi.fn();
  const emitToConsumer = vi.fn();

  const dispatchHandlers = createRpcBridgeRelayDispatch({
    hasRegisteredAgentSocketBridge: () => true,
    findAgentSocketById: (socketId) =>
      socketId === AGENT_SOCKET_ID ? { emit: dispatchAgentSocketEmit } : null,
    emitToConsumer,
    prepareAgentStreamPull: () => ({
      requestId: "req-stub",
      streamId: "stream-stub",
      windowSize: 1,
      execute: () => ({ requestId: "req-stub", streamId: "stream-stub", windowSize: 1 }),
    }),
  });

  const inboundHandlers = createRpcBridgeAgentInboundHandlers({
    emitToConsumer,
    emitRpcStreamPullForRoute: vi.fn(),
  });

  return { dispatchAgentSocketEmit, emitToConsumer, dispatchHandlers, inboundHandlers };
};

export const registerAgentAndConversation = (): void => {
  agentRegistry.registerAgentSession({
    agentId: AGENT_ID,
    socketId: AGENT_SOCKET_ID,
    userId: "user-fp-1",
    capabilities: {
      protocols: ["jsonrpc-v2"],
      encodings: ["json"],
      compressions: ["none"],
    },
    policy: "legacy_silent_takeover",
    isPeerConnected: () => true,
  });
  agentRegistry.touch(AGENT_ID, {
    markProtocolReady: true,
    socketId: AGENT_SOCKET_ID,
  });
  conversationRegistry.create({
    conversationId: CONVERSATION_ID,
    consumerSocketId: CONSUMER_SOCKET_ID,
    agentSocketId: AGENT_SOCKET_ID,
    agentId: AGENT_ID,
  });
};
