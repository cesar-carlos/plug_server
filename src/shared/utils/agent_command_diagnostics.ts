import { createHmac, randomBytes } from "node:crypto";
import {
  AgentDisconnectedBeforeDispatchError,
  AgentResponseInterruptedError,
} from "../errors/agent_disconnected_before_dispatch.error";
import { AppError } from "../errors/app_error";
import type { BridgeCommand } from "../validators/agent_command";
import { toCorrelationIds } from "./bridge_command_correlation";
import { logger } from "./logger";

// Correlate repeated failures within one process without storing a lookup table or raw IDs.
const logKey = randomBytes(32);
export const commandLogRef = (
  kind: "actor" | "agent" | "http" | "rpc" | "socket",
  value: string | undefined,
): string | undefined =>
  value
    ? createHmac("sha256", logKey)
        .update(kind)
        .update("\0")
        .update(value)
        .digest("hex")
        .slice(0, 24)
    : undefined;

interface CommandFailure {
  readonly channel: "rest" | "consumer_socket";
  readonly actorId: string | undefined;
  readonly agentId: string;
  readonly httpRequestId?: string | undefined;
  readonly command: BridgeCommand;
  readonly elapsedMs: number;
  readonly aborted: boolean;
  readonly error: unknown;
}

const failureReason = (error: unknown, aborted: boolean): string => {
  if (
    error instanceof AppError &&
    (error.code === "SQL_OPERATION_OUTCOME_UNKNOWN" || error.code === "ACTION_OUTCOME_UNKNOWN")
  ) {
    return "delivery_uncertain";
  }
  if (aborted) return "client_aborted";
  if (error instanceof AgentDisconnectedBeforeDispatchError) return error.reason;
  if (error instanceof AgentResponseInterruptedError) return "agent_disconnected_in_flight";
  if (error instanceof AppError) {
    switch (error.code) {
      case "AGENT_NOT_FOUND":
        return "catalog_missing";
      case "AGENT_INACTIVE":
        return "agent_inactive";
      case "AGENT_ACCESS_DENIED":
        return "access_denied";
      case "SERVICE_UNAVAILABLE":
        return "service_unavailable";
    }
  }
  return "command_failed";
};

const failureStatus = (error: unknown, hasId: boolean): number => {
  if (error instanceof AgentDisconnectedBeforeDispatchError) return hasId ? 200 : 503;
  return error instanceof AppError ? error.statusCode : 500;
};

/** Called only for validated commands. Never log the exception, parameters or arbitrary metadata. */
export const logAgentCommandFailure = (input: CommandFailure): void => {
  const { error, aborted, command } = input;
  const correlationCommand =
    error instanceof AgentDisconnectedBeforeDispatchError ? error.command : command;
  const rpcId = toCorrelationIds(correlationCommand)[0];
  const status = aborted ? undefined : failureStatus(error, rpcId !== undefined);
  const reason = failureReason(error, aborted);
  const level =
    reason === "delivery_uncertain" || (status !== undefined && status >= 500) ? "error" : "info";
  if (!logger.isLevelEnabled(level)) return;
  logger[level]("agent_command_failure", {
    channel: input.channel,
    reason,
    aborted,
    status,
    elapsedMs: Math.max(0, Math.round(input.elapsedMs)),
    method: Array.isArray(command) ? "batch" : command.method,
    count: Array.isArray(command) ? command.length : 1,
    agentRef: commandLogRef("agent", input.agentId),
    actorRef: commandLogRef("actor", input.actorId),
    httpRef: commandLogRef("http", input.httpRequestId),
    rpcRef: commandLogRef("rpc", rpcId),
  });
};
