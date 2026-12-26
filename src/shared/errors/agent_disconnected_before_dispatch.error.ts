import type { AgentCommandBody } from "../validators/agent_command";
import { commandOutcomeUnknown } from "./uncertain_delivery";
import { AppError } from "./app_error";

/** Local routing miss before any send. A peer's 404 is never this error. */
export class AgentRouteMissingError extends AppError {
  constructor(public readonly agentId: string) {
    super(`Agent ${agentId} not found`, { statusCode: 404, code: "NOT_FOUND" });
  }
}

/** A pending request lost its agent socket. This is not a pre-dispatch routing miss. */
export class AgentResponseInterruptedError extends AppError {
  constructor() {
    super("Agent disconnected while waiting for response", {
      statusCode: 503,
      code: "SERVICE_UNAVAILABLE",
      details: commandOutcomeUnknown,
    });
  }
}

/**
 * Thrown by {@link dispatchRpcCommandToAgent} when the catalog agent exists
 * but has no live `/agents` socket (or the registry socket id is stale).
 * REST maps this to HTTP 200 + normalized JSON-RPC `agent_offline` (-32000);
 * `error.data.reason` is `agent_disconnected_at_dispatch`.
 * Socket `agents:command` maps to `agents:command_response` with the same
 * normalized envelope (correlation ids only — pure notifications keep 503).
 */
export class AgentDisconnectedBeforeDispatchError extends Error {
  public readonly name = "AgentDisconnectedBeforeDispatchError";

  constructor(
    public readonly agentId: string,
    public readonly command: AgentCommandBody["command"],
    public readonly reason: "no_route" | "disconnected" = "disconnected",
  ) {
    super(`Agent ${agentId} is not connected`);
  }
}
